use super::unique_temp_dir;
use crate::engine::agent_context::cpp_symbols::{build_class_bases_map, resolve_symbols_in_libs};
use crate::engine::agent_context::diagnostics_query::{
    extract_missing_member_queries, extract_symbol_queries_from_diagnostics,
};
use crate::engine::agent_context::headers::{
    append_headers_for_libs, append_sketch_headers, collect_included_lib_dirs,
    collect_installed_libs_from_dir, diagnostics_satisfied_by_headers,
};
use crate::engine::agent_context::includes::{
    extract_includes_from_files, extract_includes_with_local_flags, resolve_includes,
};
use crate::engine::agent_context::repair_api::{
    build_repair_context_with_roots_cached_impl, build_repair_context_with_roots_impl,
};
use crate::engine::agent_context::similarity::resolve_removed_symbol_hints;
use crate::engine::agent_context::types::InstalledLib;
use crate::engine::diagnostics::parse_compiler_diagnostics;
use std::collections::HashSet;
use std::fs;

#[test]
fn builds_sx1278_repair_context_with_exact_api_signature() {
    let base = unique_temp_dir("flashcode_ctx_test");
    let sketch = base.join("sketch");
    let libs_root = base.join("libraries");
    let radiolib = libs_root.join("RadioLib");
    let sx_dir = radiolib.join("src").join("modules").join("SX1278");
    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(&sx_dir).unwrap();

    fs::write(
        radiolib.join("library.properties"),
        "name=RadioLib\nversion=7.1.2\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("RadioLib.h"),
        "#include \"modules/SX1278/SX1278.h\"\n",
    )
    .unwrap();
    fs::write(
        sx_dir.join("SX1278.h"),
        "class SX1278 {\npublic:\n  /// Initialize SX1278 LoRa modem\n  int16_t begin(float freq = 434.0, float bw = 125.0, uint8_t sf = 9, uint8_t cr = 7, uint8_t syncWord = 0x12, int8_t power = 10, uint16_t preambleLength = 8, uint8_t gain = 0);\n};\n",
    )
    .unwrap();

    fs::write(
        sketch.join("radio_manager.cpp"),
        "#include <RadioLib.h>\nvoid setupRadio() {\n  int state = radio.begin(868.0, 125.0, 9, 7, 0x12, 10, 8);\n}\n",
    )
    .unwrap();

    let raw_logs = "/home/user/.cache/flashcode/staging/main/radio_manager.cpp:3:21: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'\n";
    let ctx = build_repair_context_with_roots_impl(
        &sketch,
        Some("esp32:esp32:esp32"),
        raw_logs,
        &[libs_root],
        false,
        None,
    );

    assert_eq!(ctx.report.diagnostics.len(), 1);
    assert_eq!(ctx.includes.len(), 1);
    assert_eq!(
        ctx.includes[0].resolved_library.as_deref(),
        Some("RadioLib")
    );
    assert_eq!(ctx.includes[0].version.as_deref(), Some("7.1.2"));
    assert_eq!(ctx.symbols.len(), 1);
    assert_eq!(ctx.symbols[0].symbol, "SX1278::begin");
    assert!(ctx.symbols[0].declaration.contains("int16_t begin("));
    assert!(ctx.symbols[0]
        .docs_excerpt
        .as_deref()
        .unwrap()
        .contains("Initialize SX1278"));
    assert!(ctx.prompt_context.contains("RadioLib 7.1.2"));
    assert!(ctx.prompt_context.contains("int16_t begin("));
    assert!(ctx
        .prompt_context
        .contains(">>    3 |   int state = radio.begin"));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn transitive_local_includes_skip_unrelated_core_headers_and_surface_unit_macros() {
    let base = unique_temp_dir("flashcode_phase2_transitive");
    let sketch = base.join("sketch");
    let user_libs_root = base.join("user_libraries");
    let core_libs_root = base.join("core_libraries");
    let radiolib = user_libs_root.join("RadioLib");
    let sx78_dir = radiolib.join("src").join("modules").join("SX1278");
    let sx7x_dir = radiolib.join("src").join("modules").join("SX127x");
    let unused_user = user_libs_root.join("UnusedSensor");
    let wifi_core = core_libs_root.join("WiFi");
    let matter_core = core_libs_root.join("Matter");

    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(&sx78_dir).unwrap();
    fs::create_dir_all(&sx7x_dir).unwrap();
    fs::create_dir_all(unused_user.join("src")).unwrap();
    fs::create_dir_all(wifi_core.join("src")).unwrap();
    fs::create_dir_all(matter_core.join("src")).unwrap();

    fs::write(
        radiolib.join("library.properties"),
        "name=RadioLib\nversion=8.0.0\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("RadioLib.h"),
        "#include \"BuildOpt.h\"\n#include \"TypeDef.h\"\n#include \"modules/SX1278/SX1278.h\"\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("BuildOpt.h"),
        "#define RADIOLIB_UNIT_KILO (1000UL)\n#define RADIOLIB_UNIT_MEGA (1000000UL)\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("TypeDef.h"),
        "struct ConfigLoRa_t {\n  uint32_t freq = 434.0 * RADIOLIB_UNIT_MEGA;\n  uint32_t bw = 125.0 * RADIOLIB_UNIT_KILO;\n  uint8_t sf = 9;\n};\n",
    )
    .unwrap();
    fs::write(
        sx7x_dir.join("SX127x.h"),
        "class SX127x {\npublic:\n  void setIrqAction(void (*func)(void));\n};\n",
    )
    .unwrap();
    fs::write(
        sx78_dir.join("SX1278.h"),
        "#include \"../SX127x/SX127x.h\"\nclass SX1278 : public SX127x {\npublic:\n  int16_t begin(const ConfigLoRa_t& cfg);\n};\n",
    )
    .unwrap();

    // Unrelated user & core libraries that should NOT be scanned when RadioLib satisfies diagnostics
    fs::write(
        unused_user.join("library.properties"),
        "name=UnusedSensor\nversion=1.0.0\n",
    )
    .unwrap();
    fs::write(
        unused_user.join("src").join("UnusedSensor.h"),
        "#include \"config.h\"\nclass UnusedSensor {};\n",
    )
    .unwrap();
    fs::write(
        unused_user.join("src").join("config.h"),
        "#define UNUSED_CONF 1\n",
    )
    .unwrap();
    fs::write(
        wifi_core.join("library.properties"),
        "name=WiFi\nversion=3.0.0\n",
    )
    .unwrap();
    fs::write(
        wifi_core.join("src").join("WiFi.h"),
        "class WiFiClass {};\n",
    )
    .unwrap();
    fs::write(
        matter_core.join("library.properties"),
        "name=Matter\nversion=3.0.0\n",
    )
    .unwrap();
    fs::write(
        matter_core.join("src").join("Matter.h"),
        "class MatterClass {};\n",
    )
    .unwrap();

    // Sketch uses indirect local header: radio_manager.cpp -> radio_manager.h -> <RadioLib.h>
    fs::write(
        sketch.join("config.h"),
        "#define LORA_FREQ 433.0\n#define LORA_BW 125.0\n",
    )
    .unwrap();
    fs::write(
        sketch.join("radio_manager.h"),
        "#pragma once\n#include <RadioLib.h>\nvoid setupRadio();\n",
    )
    .unwrap();
    fs::write(
        sketch.join("radio_manager.cpp"),
        "#include \"config.h\"\n#include \"radio_manager.h\"\nvoid onRx();\nvoid setupRadio() {\n  int state = radio.begin(LORA_FREQ, LORA_BW, 9, 7, 0x12, 10, 8);\n  radio.setPacketReceivedAction(onRx);\n}\n",
    )
    .unwrap();

    // 1. Direct check on transitive extract_includes_from_files
    let extracted = extract_includes_from_files(&sketch, &["radio_manager.cpp".to_string()]);
    assert!(extracted.contains(&"radio_manager.h".to_string()));
    assert!(extracted.contains(&"RadioLib.h".to_string()));

    // 2. Build repair context with both user and core libs (simulating core package libraries)
    let raw_logs = "\
radio_manager.cpp:5:21: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'\n\
radio_manager.cpp:6:9: error: 'class SX1278' has no member named 'setPacketReceivedAction'\n";

    let report = parse_compiler_diagnostics(raw_logs, Some(&sketch), false);
    let mut libs = Vec::new();
    collect_installed_libs_from_dir(&user_libs_root, false, &mut libs);
    collect_installed_libs_from_dir(&core_libs_root, true, &mut libs);

    let extracted_flags =
        extract_includes_with_local_flags(&sketch, &["radio_manager.cpp".to_string()]);
    let ext_only: Vec<String> = extracted_flags
        .into_iter()
        .filter(|(_, is_local)| !*is_local)
        .map(|(h, _)| h)
        .collect();
    let includes = resolve_includes(&ext_only, &libs, &report.used_libraries);
    assert_eq!(includes.len(), 1);
    assert_eq!(includes[0].resolved_library.as_deref(), Some("RadioLib"));

    let included_dirs = collect_included_lib_dirs(&includes, &report.used_libraries);
    let symbol_queries = extract_symbol_queries_from_diagnostics(&report);
    let missing_queries = extract_missing_member_queries(&report);

    let mut seen = HashSet::new();
    let mut cached_headers = Vec::new();
    let primary: Vec<&InstalledLib> = libs
        .iter()
        .filter(|l| included_dirs.contains(&l.path.to_string_lossy().to_string()))
        .collect();
    assert_eq!(primary.len(), 1);
    assert_eq!(primary[0].name, "RadioLib");
    append_headers_for_libs(&primary, &mut seen, &mut cached_headers);
    append_sketch_headers(&sketch, &mut seen, &mut cached_headers);

    let bases = build_class_bases_map(&cached_headers);
    let symbols = resolve_symbols_in_libs(&symbol_queries, &includes, &cached_headers, &bases);
    let hints = resolve_removed_symbol_hints(&report, &cached_headers, &bases);
    assert!(
        diagnostics_satisfied_by_headers(
            &included_dirs,
            &symbol_queries,
            &missing_queries,
            &symbols,
            &hints
        ),
        "RadioLib alone must satisfy diagnostics so unrelated user/core libs are skipped"
    );
    assert!(!cached_headers
        .iter()
        .any(|h| h.lib_name == "WiFi" || h.lib_name == "Matter" || h.lib_name == "UnusedSensor"));

    // 3. Full context pack surfaces RADIOLIB_UNIT_MEGA & RADIOLIB_UNIT_KILO on ConfigLoRa_t
    let ctx = build_repair_context_with_roots_impl(
        &sketch,
        Some("esp32:esp32:esp32"),
        raw_logs,
        &[user_libs_root],
        false,
        None,
    );
    let pack = ctx.context_pack.as_ref().expect("context_pack present");
    let cfg = pack
        .dependent_types
        .iter()
        .find(|d| d.name == "ConfigLoRa_t")
        .expect("ConfigLoRa_t present");
    assert!(cfg
        .macro_definitions
        .iter()
        .any(|m| m.name == "RADIOLIB_UNIT_MEGA" && m.value.contains("1000000UL")));
    assert!(cfg
        .macro_definitions
        .iter()
        .any(|m| m.name == "RADIOLIB_UNIT_KILO" && m.value.contains("1000UL")));
    assert!(ctx.prompt_context.contains("#define RADIOLIB_UNIT_MEGA"));
    assert!(ctx.prompt_context.contains("#define RADIOLIB_UNIT_KILO"));

    // 4. Cached DiagnosticReport supplies used_libraries when raw_logs omit the table
    let mut cached_diag_report = parse_compiler_diagnostics(
        "Used library Version Path\nRadioLib 8.0.0 /opt/libs/RadioLib\n",
        Some(&sketch),
        false,
    );
    cached_diag_report.diagnostics = report.diagnostics.clone();
    let cached_ctx = build_repair_context_with_roots_cached_impl(
        &sketch,
        Some("esp32:esp32:esp32"),
        raw_logs,
        &[],
        false,
        Some(&cached_diag_report),
        None,
    );
    assert!(cached_ctx
        .libraries
        .iter()
        .any(|l| l.name == "RadioLib" && l.version.as_deref() == Some("8.0.0")));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn esp32cam_servo_eeprom_blocks_cross_arch_pollution_and_flags_board_mismatch() {
    let base = unique_temp_dir("flashcode_esp32cam_pollution");
    let sketch = base.join("sketch");
    let user_libs = base.join("user_libraries");
    let esp_eeprom = user_libs.join("EEPROM_ESP32");
    let avr_eeprom = user_libs.join("EEPROM_AVR");
    let servo_lib = user_libs.join("Servo");
    let fastled_lib = user_libs.join("FastLED");

    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(esp_eeprom.join("src")).unwrap();
    fs::create_dir_all(avr_eeprom.join("src")).unwrap();
    fs::create_dir_all(servo_lib.join("src").join("esp32")).unwrap();
    fs::create_dir_all(fastled_lib.join("src")).unwrap();

    fs::write(
        esp_eeprom.join("library.properties"),
        "name=EEPROM\nversion=4.0.0\narchitectures=esp32\n",
    )
    .unwrap();
    fs::write(
        esp_eeprom.join("src").join("EEPROM.h"),
        "class EEPROMClass {\npublic:\n  bool begin(size_t size);\n  uint8_t read(int address);\n  void write(int address, uint8_t value);\n  bool commit();\n};\n",
    )
    .unwrap();

    fs::write(
        avr_eeprom.join("library.properties"),
        "name=EEPROM\nversion=2.0\narchitectures=avr\n",
    )
    .unwrap();
    fs::write(
        avr_eeprom.join("src").join("EEPROM.h"),
        "class EEPROMClass {\npublic:\n  void update(int idx, uint8_t val);\n};\n",
    )
    .unwrap();

    fs::write(
        servo_lib.join("library.properties"),
        "name=Servo\nversion=1.3.0\narchitectures=avr\n",
    )
    .unwrap();
    fs::write(
        servo_lib.join("src").join("Servo.h"),
        "#include \"esp32/ServoTimers.h\"\n",
    )
    .unwrap();
    let servo_timers_abs = servo_lib.join("src").join("esp32").join("ServoTimers.h");
    fs::write(
        &servo_timers_abs,
        "#define LEDC_MAX_BIT_WIDTH SOC_LEDC_TIMER_BIT_WIDE_NUM\n",
    )
    .unwrap();

    fs::write(
        fastled_lib.join("library.properties"),
        "name=FastLED\nversion=3.10.10\narchitectures=*\n",
    )
    .unwrap();
    fs::write(
        fastled_lib.join("src").join("FastLED.h"),
        "#define FASTLED_LEDC SOC_LEDC_TIMER_BIT_WIDE_NUM\n",
    )
    .unwrap();

    fs::write(
        sketch.join("main.ino"),
        "#include <Servo.h>\n#include <EEPROM.h>\nconst int MQ135_PIN = A0;\nvoid setup() { float v = analogRead(MQ135_PIN) * (5.0 / 1023.0); (void)v; }\nvoid moveGate(int p) { EEPROM.update(0, p); }\n",
    )
    .unwrap();

    let raw_logs = format!(
        "{}:1:33: error: 'SOC_LEDC_TIMER_BIT_WIDE_NUM' was not declared in this scope; did you mean 'SOC_LEDC_TIMER_BIT_WIDTH'?\n\
main.ino:5:29: error: 'class EEPROMClass' has no member named 'update'\n\
Used library Version Path\n\
Servo 1.3.0 {}\n\
EEPROM 4.0.0 {}\n\
Used platform Version Path\n\
esp32:esp32 4.0.0 /opt/esp32/4.0.0\n",
        servo_timers_abs.display(),
        servo_lib.display(),
        esp_eeprom.display()
    );

    let ctx = build_repair_context_with_roots_impl(
        &sketch,
        Some("esp32:esp32:esp32cam"),
        &raw_logs,
        &[user_libs],
        false,
        Some(4_000),
    );

    assert!(
        !ctx.prompt_context.contains("EEPROM 2.0"),
        "AVR EEPROM 2.0 must never leak into ESP32-CAM preflight context:\n{}",
        ctx.prompt_context
    );
    assert!(
        !ctx.prompt_context.contains("FastLED"),
        "Unrelated FastLED must never leak into ServoTimers.h diagnostic:\n{}",
        ctx.prompt_context
    );
    assert!(
        ctx.prompt_context.contains("[read-only external library]"),
        "ServoTimers.h diagnostic must be flagged read-only:\n{}",
        ctx.prompt_context
    );
    assert!(
        ctx.prompt_context.contains("Actual Available Members"),
        "EEPROM 4.0.0 actual public methods must be surfaced:\n{}",
        ctx.prompt_context
    );
    assert!(
        ctx.prompt_context.contains("bool commit()"),
        "ESP32 EEPROM commit() should appear:\n{}",
        ctx.prompt_context
    );
    assert!(
        ctx.prompt_context.contains("Possible board mismatch"),
        "AVR-on-ESP32 board mismatch notice must be emitted:\n{}",
        ctx.prompt_context
    );
    assert!(
        ctx.prompt_context.contains("[arch: avr]"),
        "Library architectures metadata must appear in section 7:\n{}",
        ctx.prompt_context
    );

    let _ = fs::remove_dir_all(&base);
}
