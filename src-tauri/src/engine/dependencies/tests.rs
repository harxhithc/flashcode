use super::*;
use std::fs;
use std::path::{Path, PathBuf};

struct TempRoot(PathBuf);
impl TempRoot {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("flashcode_deps_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).expect("create temp dir");
        Self(p)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn ignores_esp32_and_arduino_core_bundled_headers_and_comments() {
    let code = r#"
        // #include <CommentedOut.h>
        /* #include <BlockCommented.h> */
        #include <Wire.h>
        #include <SPI.h>
        #include <WiFi.h>
        #include <WiFiClientSecure.h>
        #include <HTTPClient.h>
        #include <WebServer.h>
        #include <ESPmDNS.h>
        #include <Preferences.h>
        #include <esp_camera.h>
        #include <vector>
        #include <cstddef>
        #include <ArduinoJson.h> // parse -> payload
        #include <ESP32Servo.h>
    "#;

    let headers = DependencyEngine::extract_include_headers(code);
    assert_eq!(headers, vec!["ArduinoJson.h", "ESP32Servo.h"]);
}

#[test]
fn scans_disk_for_installed_core_and_user_headers_and_normalizes_names() {
    let tmp = TempRoot::new("roots");
    let core_lib_src = tmp
        .path()
        .join("arduino15/packages/esp32/hardware/esp32/3.3.7/libraries/MyVendorMod/src");
    fs::create_dir_all(&core_lib_src).expect("create core lib");
    fs::write(core_lib_src.join("CustomCoreMod.h"), "// core header").expect("write h");

    let user_lib_src = tmp.path().join("Arduino/libraries/HX711_Lib/src");
    fs::create_dir_all(&user_lib_src).expect("create user lib");
    fs::write(user_lib_src.join("HX711.h"), "// user header").expect("write hx711");

    let installed = vec![InstalledLibrary {
        name: "LiquidCrystal I2C".into(),
        version: "1.1.4".into(),
        location: "user".into(),
    }];

    let code = r#"
        #include <CustomCoreMod.h>
        #include "HX711.h"
        #include <LiquidCrystal_I2C.h>
        #include <WiFiClientSecure.h>
        #include <ESP32Servo.h>
        #include <MFRC522.h>
    "#;

    let missing = DependencyEngine::scan_missing_with_roots(
        code,
        &[],
        &installed,
        &[tmp.path().join("Arduino/libraries")],
        &[tmp.path().join("arduino15")],
    );

    let names: Vec<&str> = missing
        .iter()
        .map(|m| m.suggested_library.as_str())
        .collect();
    assert_eq!(names, vec!["ESP32Servo", "MFRC522"]);
}

#[test]
fn resolves_tinygps_plus_plus_and_registry_provides_includes_and_multi_file_sketches() {
    let tmp = TempRoot::new("registry");
    let arduino15 = tmp.path().join("arduino15");
    let sketch_dir = tmp.path().join("lora_spotter");
    fs::create_dir_all(&arduino15).unwrap();
    fs::create_dir_all(sketch_dir.join("src")).unwrap();
    fs::write(sketch_dir.join("config.h"), "#pragma once\n").unwrap();
    fs::write(sketch_dir.join("src/pins.h"), "#pragma once\n").unwrap();

    let index_json = r#"{
      "libraries": [
        { "name": "TinyGPSPlus", "providesIncludes": [] },
        { "name": "TinyGPSPlusPlus", "providesIncludes": [] },
        { "name": "NimBLE-Arduino", "providesIncludes": ["NimBLEDevice.h"] },
        { "name": "RadioLib", "providesIncludes": ["RadioLib.h"] },
        { "name": "EasyMQTT", "providesIncludes": ["ArduinoJson.h"] },
        { "name": "ArduinoJson", "providesIncludes": [] }
      ]
    }"#;
    fs::write(arduino15.join("library_index.json"), index_json).unwrap();

    let ino = r#"
        #include "config.h"
        #include "src/pins.h"
        #include "private_uncreated.h"
        #include <RadioLib.h>
    "#;
    let gps_h = r#"
        #include <TinyGPS++.h>
        #include <NimBLEDevice.h>
        #include <ArduinoJson.h>
        #include <UnknownExternalOnly.h>
    "#;

    let missing = DependencyEngine::scan_missing_multi_with_roots(
        &[ino, gps_h],
        &[],
        &[],
        &[tmp.path().join("Arduino/libraries")],
        std::slice::from_ref(&arduino15),
        Some(&sketch_dir),
    );

    let summary: Vec<(&str, &str, bool)> = missing
        .iter()
        .map(|m| {
            (
                m.header.as_str(),
                m.suggested_library.as_str(),
                m.auto_installable,
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("RadioLib.h", "RadioLib", true),
            ("TinyGPS++.h", "TinyGPSPlus", true),
            ("NimBLEDevice.h", "NimBLE-Arduino", true),
            ("ArduinoJson.h", "ArduinoJson", true),
            ("UnknownExternalOnly.h", "UnknownExternalOnly", false),
        ]
    );

    let idx = load_registry_index_from_roots(&[arduino15]).unwrap();
    assert_eq!(
        DependencyEngine::resolve_library_name_with_index("TinyGPS++", Some(&idx)).as_deref(),
        Some("TinyGPSPlus")
    );
    assert_eq!(
        DependencyEngine::resolve_library_name_with_index("tinygps++.h", Some(&idx)).as_deref(),
        Some("TinyGPSPlus")
    );
    assert_eq!(
        DependencyEngine::resolve_library_name_with_index("NimBLEDevice.h", Some(&idx)).as_deref(),
        Some("NimBLE-Arduino")
    );
}

#[test]
fn scans_unopened_sketch_disk_sources_while_respecting_open_buffers() {
    let tmp = TempRoot::new("unopened_disk_sources");
    let sketch_dir = tmp.path().join("multi_sketch");
    fs::create_dir_all(&sketch_dir).unwrap();

    // Unopened helper.cpp on disk includes ArduinoJson.h
    fs::write(
        sketch_dir.join("helper.cpp"),
        "#include <ArduinoJson.h>\nvoid helper() {}\n",
    )
    .unwrap();
    // Open main.ino has a stale version on disk with UnknownOnDisk.h,
    // while the live unsaved editor buffer replaced it with PubSubClient.h
    fs::write(
        sketch_dir.join("main.ino"),
        "#include <UnknownOnDisk.h>\nvoid setup() {}\nvoid loop() {}\n",
    )
    .unwrap();

    let live_main = "#include <PubSubClient.h>\nvoid setup() {}\nvoid loop() {}\n";
    let missing = DependencyEngine::scan_missing_multi_with_roots(
        &[live_main],
        &["main.ino".to_string()],
        &[],
        &[],
        &[],
        Some(&sketch_dir),
    );

    let headers: Vec<&str> = missing.iter().map(|m| m.header.as_str()).collect();
    assert!(
        headers.contains(&"PubSubClient.h"),
        "Expected live open buffer include PubSubClient.h, got {:?}",
        headers
    );
    assert!(
        headers.contains(&"ArduinoJson.h"),
        "Expected unopened disk file include ArduinoJson.h, got {:?}",
        headers
    );
    assert!(
        !headers.contains(&"UnknownOnDisk.h"),
        "Stale disk version of open main.ino should be shadowed by live buffer, got {:?}",
        headers
    );
}

#[test]
fn curated_header_fallback_and_builtin_prefixes_behave_consistently() {
    assert!(DependencyEngine::is_builtin_core_header(""));
    assert!(DependencyEngine::is_builtin_core_header("avr/pgmspace.h"));
    assert!(DependencyEngine::is_builtin_core_header(
        "freertos/FreeRTOS.h"
    ));
    assert!(!DependencyEngine::is_builtin_core_header("DHT.h"));

    assert_eq!(normalize_token("TinyGPS++"), "tinygpsplus");
    assert_eq!(strip_header_ext("Sensor.HPP"), "Sensor");
    assert_eq!(strip_header_ext(".h"), ".h");

    let resolved = DependencyEngine::resolve_header_with_index("DHT.h", None);
    assert_eq!(resolved.suggested_library, "DHT sensor library");
    assert!(resolved.resolved_in_registry);

    let unknown = DependencyEngine::resolve_header_with_index("SomePrivateHeader.h", None);
    assert_eq!(unknown.suggested_library, "SomePrivateHeader");
    assert!(!unknown.resolved_in_registry);

    let missing = DependencyEngine::scan_missing_with_roots(
        "#include \"local_only.h\"\n#include <DHT.h>\n#include <TotallyUnknownLib.h>\n",
        &[],
        &[],
        &[],
        &[],
    );
    let summary: Vec<(&str, &str, bool)> = missing
        .iter()
        .map(|m| {
            (
                m.header.as_str(),
                m.suggested_library.as_str(),
                m.auto_installable,
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("DHT.h", "DHT sensor library", true),
            ("TotallyUnknownLib.h", "TotallyUnknownLib", true),
        ]
    );
}

#[test]
fn scan_disk_libraries_reads_library_properties_via_shared_parser() {
    let tmp = TempRoot::new("disk_libs");
    let valid = tmp.path().join("MySensor");
    fs::create_dir_all(&valid).unwrap();
    fs::write(
        valid.join("library.properties"),
        "# comment\nname=My Sensor\nversion=2.3.4\n",
    )
    .unwrap();

    let unnamed = tmp.path().join("Unnamed");
    fs::create_dir_all(&unnamed).unwrap();
    fs::write(unnamed.join("library.properties"), "name=\nversion=1.0.0\n").unwrap();

    let scanned = DependencyEngine::scan_disk_libraries_with_paths(tmp.path());
    assert_eq!(scanned.len(), 1);
    assert_eq!(scanned[0].0.name, "My Sensor");
    assert_eq!(scanned[0].0.version, "2.3.4");
    assert_eq!(scanned[0].0.location, "user");
    assert_eq!(scanned[0].1, valid);
}

#[test]
fn registry_index_reads_compact_cache_without_touching_raw_index() {
    use crate::engine::library_manager::catalog::index_parse_count_for;
    use std::time::{Duration, UNIX_EPOCH};

    let tmp = TempRoot::new("compact_cache");
    let arduino15 = tmp.path().join("arduino15");
    let cache_dir = tmp.path().join("cache");
    fs::create_dir_all(&arduino15).unwrap();

    let index_path = arduino15.join("library_index.json");
    let raw = r#"{"libraries":[{"name":"CustomWidget","version":"1.0.0","providesIncludes":["CustomWidgetHdr.h"]}]}"#;
    fs::write(&index_path, raw).unwrap();
    let fixed_time = UNIX_EPOCH + Duration::new(1_700_000_123, 250_000_000);
    fs::File::options()
        .write(true)
        .open(&index_path)
        .unwrap()
        .set_modified(fixed_time)
        .unwrap();

    // Cold load populates registry_index_v1.json and lib_catalog_v2.json via one parse.
    let first = load_registry_index_from_roots_with_cache(
        std::slice::from_ref(&arduino15),
        Some(&cache_dir),
    )
    .unwrap();
    assert_eq!(
        first.resolve_by_include("CustomWidgetHdr.h"),
        Some("CustomWidget")
    );
    assert_eq!(index_parse_count_for(&index_path), 1);
    assert!(registry_index_cache_path(&cache_dir).is_file());

    // Overwrite raw library_index.json with invalid JSON of identical length & mtime, then evict
    // the in-memory cache: a valid read proves only registry_index_v1.json was touched.
    let corrupt = "X".repeat(raw.len());
    fs::write(&index_path, &corrupt).unwrap();
    fs::File::options()
        .write(true)
        .open(&index_path)
        .unwrap()
        .set_modified(fixed_time)
        .unwrap();
    evict_registry_mem_cache(&index_path);

    let second = load_registry_index_from_roots_with_cache(
        std::slice::from_ref(&arduino15),
        Some(&cache_dir),
    )
    .unwrap();
    assert_eq!(
        second.resolve_by_include("CustomWidgetHdr.h"),
        Some("CustomWidget")
    );
    assert_eq!(index_parse_count_for(&index_path), 1);
}

#[test]
fn installed_libraries_cache_invalidates_when_library_added_or_props_updated() {
    use std::time::{Duration, UNIX_EPOCH};

    let tmp = TempRoot::new("installed_fp_cache");
    let lib_a = tmp.path().join("LibA");
    fs::create_dir_all(&lib_a).unwrap();
    let props_a = lib_a.join("library.properties");
    fs::write(&props_a, "name=LibA\nversion=1.0.0\n").unwrap();
    let t1 = UNIX_EPOCH + Duration::new(1_700_000_200, 100_000_000);
    fs::File::options()
        .write(true)
        .open(&props_a)
        .unwrap()
        .set_modified(t1)
        .unwrap();

    let (_, first) = DependencyEngine::cached_disk_libraries_with_paths(tmp.path());
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].0.version, "1.0.0");

    // Same-second sub-second mtime change on library.properties invalidates cache.
    fs::write(&props_a, "name=LibA\nversion=1.0.1\n").unwrap();
    let t2 = UNIX_EPOCH + Duration::new(1_700_000_200, 600_000_000);
    fs::File::options()
        .write(true)
        .open(&props_a)
        .unwrap()
        .set_modified(t2)
        .unwrap();
    let (_, second) = DependencyEngine::cached_disk_libraries_with_paths(tmp.path());
    assert_eq!(second.len(), 1);
    assert_eq!(second[0].0.version, "1.0.1");

    // Adding a second library directory invalidates cache immediately.
    let lib_b = tmp.path().join("LibB");
    fs::create_dir_all(&lib_b).unwrap();
    fs::write(
        lib_b.join("library.properties"),
        "name=LibB\nversion=2.0.0\n",
    )
    .unwrap();
    let (_, third) = DependencyEngine::cached_disk_libraries_with_paths(tmp.path());
    assert_eq!(third.len(), 2);
}
