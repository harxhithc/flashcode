use super::*;

#[test]
fn parses_sx1278_diagnostic_and_used_libraries() {
    let dir = std::env::temp_dir().join(format!(
        "flashcode_diag_test_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    let src = dir.join("radio_manager.cpp");
    fs::write(
        &src,
        "#include <RadioLib.h>\nvoid setupRadio() {\n  int state = radio.begin(868.0, 125.0, 9, 7, 0x12, 10, 8);\n}\n",
    )
    .unwrap();

    let raw = "/home/user/.cache/flashcode/staging/main/radio_manager.cpp:3:21: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'\n\
         /home/user/Arduino/libraries/RadioLib/src/modules/SX1278/SX1278.h:142:13: note: candidate: 'int16_t SX1278::begin(float, float, uint8_t, uint8_t, uint8_t, int8_t, uint16_t, uint8_t)'\n\
         Used library  Version Path\n\
         RadioLib      7.1.2   /home/user/Arduino/libraries/RadioLib\n\
         \n\
         Used platform Version Path\n\
         esp32:esp32   2.0.14  /home/user/.arduino15/packages/esp32/hardware/esp32/2.0.14\n";

    let report = parse_compiler_diagnostics(raw, Some(&dir), false);
    assert!(!report.success);
    assert_eq!(report.raw_error_count, 1);
    assert_eq!(report.diagnostics.len(), 1);
    let d = &report.diagnostics[0];
    assert_eq!(d.file, "radio_manager.cpp");
    assert_eq!(d.line, 3);
    assert_eq!(d.column, Some(21));
    assert_eq!(d.code.as_deref(), Some("no_matching_function"));
    assert!(d
        .source_line
        .as_deref()
        .unwrap()
        .contains("radio.begin(868.0"));
    assert_eq!(d.context_lines.len(), 4);
    assert_eq!(d.notes.len(), 1);
    assert!(d.notes[0].contains("candidate:"));
    assert_eq!(report.used_libraries.len(), 1);
    assert_eq!(report.used_libraries[0].name, "RadioLib");
    assert_eq!(report.used_libraries[0].version.as_deref(), Some("7.1.2"));
    assert_eq!(report.used_platforms.len(), 1);
    assert_eq!(report.used_platforms[0].platform, "esp32:esp32");

    let _ = fs::remove_dir_all(&dir);
}
