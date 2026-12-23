use super::*;

#[test]
fn parses_catalog_and_merges_installed_update_status() {
    let catalog_json = r#"{
      "libraries": [
        {
          "name": "Adafruit NeoPixel",
          "available_versions": ["1.10.0", "1.12.3"],
          "latest": {
            "author": "Adafruit",
            "version": "1.12.3",
            "sentence": "Arduino library for controlling single-wire LED pixels.",
            "category": "Display"
          }
        },
        {
          "name": "ArduinoJson",
          "available_versions": ["6.21.5", "7.2.1"],
          "latest": {
            "author": "Benoit Blanchon",
            "version": "7.2.1",
            "sentence": "An efficient C++ JSON library",
            "category": "Data Processing"
          }
        }
      ]
    }"#;
    let installed_json = r#"{
      "installed_libraries": [
        {
          "library": {
            "name": "Adafruit NeoPixel",
            "author": "Adafruit",
            "sentence": "LED pixels",
            "category": "Display",
            "version": "1.10.0",
            "install_dir": "/home/user/Arduino/libraries/Adafruit_NeoPixel"
          }
        }
      ]
    }"#;

    let catalog = parse_catalog_libraries_json(catalog_json);
    let installed = parse_installed_libraries_json(installed_json);
    let res = filter_and_merge_libraries(&catalog, &installed, "adafruit", "All", false);
    assert_eq!(res.total, 1);
    assert!(!res.has_more);
    assert_eq!(res.libraries[0].name, "Adafruit NeoPixel");
    assert!(res.libraries[0].is_installed);
    assert_eq!(
        res.libraries[0].installed_version.as_deref(),
        Some("1.10.0")
    );
    assert_eq!(res.libraries[0].latest_version, "1.12.3");
    assert_eq!(res.libraries[0].has_update, Some(true));
    assert_eq!(
        res.libraries[0].available_versions,
        vec!["1.12.3", "1.10.0"]
    );
}

#[test]
fn installed_only_filters_locally_by_query_and_category() {
    let installed_json = r#"{
      "installed_libraries": [
        { "library": { "name": "TinyGPS", "author": "Mikal", "sentence": "GPS", "category": "Sensors", "version": "13.0.0" } },
        { "library": { "name": "Adafruit GFX Library", "author": "Adafruit", "sentence": "Graphics", "category": "Display", "version": "1.11.0" } }
      ]
    }"#;
    let installed = parse_installed_libraries_json(installed_json);
    let res = filter_and_merge_libraries(&[], &installed, "adafruit", "Display", true);
    assert_eq!(res.total, 1);
    assert_eq!(res.libraries[0].name, "Adafruit GFX Library");
}

#[test]
fn paginates_top_results_and_ranks_popular_essentials_before_obscure() {
    let catalog: Vec<CatalogEntry> = vec![
        to_catalog_entry(ArduinoLibrary {
            name: "AAA Obscure Lib".into(),
            author: "".into(),
            maintainer: None,
            sentence: "".into(),
            paragraph: None,
            website: None,
            category: "Other".into(),
            latest_version: "1.0.0".into(),
            available_versions: vec!["1.0.0".into()],
            is_installed: false,
            has_update: Some(false),
            installed_version: None,
            install_dir: None,
        }),
        to_catalog_entry(ArduinoLibrary {
            name: "ArduinoJson".into(),
            author: "Benoit".into(),
            maintainer: None,
            sentence: "JSON".into(),
            paragraph: None,
            website: None,
            category: "Data Processing".into(),
            latest_version: "7.2.1".into(),
            available_versions: vec!["7.2.1".into()],
            is_installed: false,
            has_update: Some(false),
            installed_version: None,
            install_dir: None,
        }),
        to_catalog_entry(ArduinoLibrary {
            name: "ZZZ Another Lib".into(),
            author: "".into(),
            maintainer: None,
            sentence: "".into(),
            paragraph: None,
            website: None,
            category: "Other".into(),
            latest_version: "1.0.0".into(),
            available_versions: vec!["1.0.0".into()],
            is_installed: false,
            has_update: Some(false),
            installed_version: None,
            install_dir: None,
        }),
    ];
    let by_name: HashMap<String, usize> = catalog
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect();

    let page1 = query_indexed_paginated(
        &catalog,
        &by_name,
        &[],
        LibraryQuery {
            query: "",
            category: "All",
            installed_only: false,
            offset: 0,
            limit: 2,
        },
    );
    assert_eq!(page1.total, 3);
    assert!(page1.has_more);
    assert_eq!(page1.libraries.len(), 2);
    assert_eq!(page1.libraries[0].name, "ArduinoJson");

    let page2 = query_indexed_paginated(
        &catalog,
        &by_name,
        &[],
        LibraryQuery {
            query: "",
            category: "All",
            installed_only: false,
            offset: 2,
            limit: 2,
        },
    );
    assert_eq!(page2.total, 3);
    assert!(!page2.has_more);
    assert_eq!(page2.libraries.len(), 1);
    assert_eq!(page2.libraries[0].name, "ZZZ Another Lib");
}

#[test]
fn search_matches_provides_includes_and_header_aliases() {
    let catalog_json = r#"{
      "libraries": [
        {
          "name": "TinyGPSPlus",
          "available_versions": ["1.0.3"],
          "latest": {
            "author": "Mikal Hart",
            "version": "1.0.3",
            "sentence": "TinyGPSPlus provides object-oriented parsing of GPS sentences",
            "category": "Communication"
          }
        },
        {
          "name": "NimBLE-Arduino",
          "available_versions": ["1.4.2"],
          "latest": {
            "author": "h2zero",
            "version": "1.4.2",
            "sentence": "Bluetooth low energy stack",
            "category": "Communication",
            "provides_includes": ["NimBLEDevice.h"]
          }
        }
      ]
    }"#;

    let entries = catalog::parse_catalog_entries_json(catalog_json);
    let by_name: HashMap<String, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect();

    let gps_res = query_indexed_paginated(
        &entries,
        &by_name,
        &[],
        LibraryQuery {
            query: "TinyGPS++.h",
            category: "All",
            installed_only: false,
            offset: 0,
            limit: 10,
        },
    );
    assert_eq!(gps_res.total, 1);
    assert_eq!(gps_res.libraries[0].name, "TinyGPSPlus");

    let ble_res = query_indexed_paginated(
        &entries,
        &by_name,
        &[],
        LibraryQuery {
            query: "NimBLEDevice.h",
            category: "All",
            installed_only: false,
            offset: 0,
            limit: 10,
        },
    );
    assert_eq!(ble_res.total, 1);
    assert_eq!(ble_res.libraries[0].name, "NimBLE-Arduino");
    assert!(ble_res.catalog_available);
}

#[test]
fn parses_disk_library_index_sorts_semver_and_backfills_installed_metadata() {
    let raw_index = r#"{
      "libraries": [
        { "name": "ArduinoJson", "version": "6.21.6", "author": "Benoit", "sentence": "JSON", "category": "Data Processing" },
        { "name": "ArduinoJson", "version": "7.4.3", "author": "Benoit Blanchon", "sentence": "Efficient C++ JSON", "category": "Data Processing" },
        { "name": "ArduinoJson", "version": "7.2.2", "author": "Benoit", "sentence": "JSON", "category": "Data Processing" },
        { "name": "TinyGPSPlus", "version": "1.0.3", "author": "Mikal Hart", "sentence": "GPS NMEA parser", "category": "Communication" }
      ]
    }"#;

    let entries = catalog::parse_library_index_entries_json(raw_index);
    assert_eq!(entries.len(), 2);
    let by_name: HashMap<String, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect();

    let aj = &entries[by_name["arduinojson"]].item;
    assert_eq!(aj.latest_version, "7.4.3");
    assert_eq!(aj.available_versions, vec!["7.4.3", "7.2.2", "6.21.6"]);

    // Disk-only installed item missing author/sentence/category gets enriched and semver checked.
    let installed = vec![ArduinoLibrary {
        name: "ArduinoJson".into(),
        author: String::new(),
        maintainer: None,
        sentence: String::new(),
        paragraph: None,
        website: None,
        category: "Uncategorized".into(),
        latest_version: "8.0.0".into(),
        available_versions: vec!["8.0.0".into()],
        is_installed: true,
        has_update: Some(false),
        installed_version: Some("8.0.0".into()),
        install_dir: Some("/tmp/ArduinoJson".into()),
    }];

    let inst_res = query_indexed_paginated(
        &entries,
        &by_name,
        &installed,
        LibraryQuery {
            query: "",
            category: "All",
            installed_only: true,
            offset: 0,
            limit: 10,
        },
    );
    assert_eq!(inst_res.total, 1);
    assert!(inst_res.catalog_available);
    assert_eq!(inst_res.libraries[0].author, "Benoit Blanchon");
    assert_eq!(inst_res.libraries[0].category, "Data Processing");
    // Installed 8.0.0 is newer than catalog 7.4.3 -> must not report a false update.
    assert_eq!(inst_res.libraries[0].has_update, Some(false));

    let empty_res = query_indexed_paginated(
        &[],
        &HashMap::new(),
        &[],
        LibraryQuery {
            query: "TinyGPS",
            category: "All",
            installed_only: false,
            offset: 0,
            limit: 10,
        },
    );
    assert!(!empty_res.catalog_available);
}

#[test]
fn compares_semver_versions_and_handles_prerelease_and_malformed_inputs() {
    use std::cmp::Ordering;

    assert_eq!(
        catalog::compare_versions("1.0.10", "1.0.9"),
        Ordering::Greater
    );
    assert_eq!(
        catalog::compare_versions("v1.2.0", "1.2.0"),
        Ordering::Equal
    );
    assert_eq!(
        catalog::compare_versions("1.0.0-alpha", "1.0.0"),
        Ordering::Less
    );
    assert_eq!(
        catalog::compare_versions("1.0.0-alpha", "1.0.0-beta"),
        Ordering::Less
    );
    assert!(catalog::is_newer_version("1.0.10", "1.0.9"));
    assert!(!catalog::is_newer_version("1.0.0", "1.0.0"));
    assert!(!catalog::is_newer_version("", "1.0.0"));
    assert!(!catalog::is_newer_version("1.0.0", ""));

    assert!(parse_catalog_libraries_json("{not json").is_empty());
    assert!(parse_installed_libraries_json("{}").is_empty());
}

#[test]
fn pagination_clamps_limits_and_handles_out_of_range_offsets() {
    let raw = r#"{
      "libraries": [
        { "name": "Alpha", "available_versions": ["1.0.0"], "latest": { "version": "1.1.0" } },
        { "name": "Beta", "available_versions": ["2.0.0"], "latest": { "version": "2.0.0" } },
        { "name": "", "available_versions": ["1.0.0"], "latest": { "version": "1.0.0" } }
      ]
    }"#;
    let entries = catalog::parse_catalog_entries_json(raw);
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].item.available_versions, vec!["1.1.0", "1.0.0"]);

    let by_name: HashMap<String, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect();

    let exact = query_indexed_paginated(
        &entries,
        &by_name,
        &[],
        LibraryQuery {
            query: "",
            category: "All",
            installed_only: false,
            offset: 0,
            limit: 2,
        },
    );
    assert_eq!(exact.total, 2);
    assert!(!exact.has_more);

    let past_end = query_indexed_paginated(
        &entries,
        &by_name,
        &[],
        LibraryQuery {
            query: "",
            category: "All",
            installed_only: false,
            offset: 10,
            limit: 0,
        },
    );
    assert_eq!(past_end.total, 2);
    assert!(past_end.libraries.is_empty());
    assert!(!past_end.has_more);
}

#[test]
fn single_index_parse_builds_both_catalog_and_registry_caches() {
    use crate::engine::dependencies::{
        evict_registry_mem_cache, load_registry_index_from_roots_with_cache,
        registry_index_cache_path,
    };
    use std::fs;

    let root = std::env::temp_dir().join(format!("fc_single_parse_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let arduino15 = root.join("arduino15");
    let cache_dir = root.join("cache");
    fs::create_dir_all(&arduino15).unwrap();
    let index_path = arduino15.join("library_index.json");
    fs::write(
        &index_path,
        r#"{"libraries":[{"name":"AcmeRadio","version":"2.1.0","providesIncludes":["AcmeRF.h"]}]}"#,
    )
    .unwrap();

    // Catalog load parses once and produces both cache files without .tmp leftovers.
    let entries = catalog::load_catalog_entries_from_path(&index_path, &cache_dir);
    assert_eq!(entries.len(), 1);
    assert_eq!(catalog::index_parse_count_for(&index_path), 1);
    assert!(catalog::lib_catalog_cache_path(&cache_dir).is_file());
    assert!(registry_index_cache_path(&cache_dir).is_file());

    // Registry load hits mem cache, then after eviction hits registry_index_v1.json (still 1 parse).
    let reg1 = load_registry_index_from_roots_with_cache(
        std::slice::from_ref(&arduino15),
        Some(&cache_dir),
    )
    .unwrap();
    assert_eq!(reg1.resolve_by_include("AcmeRF.h"), Some("AcmeRadio"));
    evict_registry_mem_cache(&index_path);
    let reg2 = load_registry_index_from_roots_with_cache(
        std::slice::from_ref(&arduino15),
        Some(&cache_dir),
    )
    .unwrap();
    assert_eq!(reg2.resolve_by_include("AcmeRF.h"), Some("AcmeRadio"));
    assert_eq!(catalog::index_parse_count_for(&index_path), 1);

    let tmp_files: Vec<_> = fs::read_dir(&cache_dir)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(tmp_files.is_empty(), "leftover tmp files: {:?}", tmp_files);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn catalog_cache_invalidates_on_subsecond_mtime_change() {
    use std::fs;
    use std::time::{Duration, UNIX_EPOCH};

    let root = std::env::temp_dir().join(format!("fc_subsec_mtime_{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let cache_dir = root.join("cache");
    fs::create_dir_all(&root).unwrap();
    let index_path = root.join("library_index.json");

    fs::write(
        &index_path,
        r#"{"libraries":[{"name":"AlphaLib","version":"1.0.0"}]}"#,
    )
    .unwrap();
    fs::File::options()
        .write(true)
        .open(&index_path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::new(1_700_000_500, 100_000_000))
        .unwrap();
    let first = catalog::load_catalog_entries_from_path(&index_path, &cache_dir);
    assert_eq!(first[0].item.name, "AlphaLib");
    assert_eq!(catalog::index_parse_count_for(&index_path), 1);

    // Same second, identical byte length, different subsecond mtime -> must rebuild.
    fs::write(
        &index_path,
        r#"{"libraries":[{"name":"OmegaLib","version":"1.0.0"}]}"#,
    )
    .unwrap();
    fs::File::options()
        .write(true)
        .open(&index_path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::new(1_700_000_500, 750_000_000))
        .unwrap();
    let second = catalog::load_catalog_entries_from_path(&index_path, &cache_dir);
    assert_eq!(second[0].item.name, "OmegaLib");
    assert_eq!(catalog::index_parse_count_for(&index_path), 2);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn search_libraries_on_warm_catalog_resolves_non_curated_include_without_registry_index() {
    let raw_index = r#"{
      "libraries": [
        { "name": "ObscureFoo", "version": "1.2.3", "providesIncludes": ["VeryCustomFooHeader.h"] },
        { "name": "OtherBar", "version": "1.0.0", "providesIncludes": ["Bar.h"] }
      ]
    }"#;
    let entries = catalog::parse_library_index_entries_json(raw_index);
    let by_name: HashMap<String, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.name_lower.clone(), i))
        .collect();
    let res = query_indexed_paginated(
        &entries,
        &by_name,
        &[],
        LibraryQuery {
            query: "VeryCustomFooHeader.h",
            category: "All",
            installed_only: false,
            offset: 0,
            limit: 10,
        },
    );
    assert_eq!(res.total, 1);
    assert_eq!(res.libraries[0].name, "ObscureFoo");
}

#[tokio::test]
async fn search_libraries_installed_only_returns_immediately_when_catalog_cold() {
    let state = std::sync::Arc::new(LibraryCatalogState::new());
    let res = search_libraries(&state, String::new(), "All".to_string(), true, false, 0, 10).await;
    assert!(!res.catalog_available);
    assert!(state.catalog_cache.lock().await.is_none());
}
