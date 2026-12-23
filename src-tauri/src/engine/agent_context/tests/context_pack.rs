use super::unique_temp_dir;
use crate::engine::agent_context::repair_api::build_repair_context_with_roots_impl;
use std::fs;

#[test]
fn radiolib_v8_context_pack_resolves_dependent_types_replacement_hints_and_examples() {
    let base = unique_temp_dir("flashcode_radiolib8_pack");
    let sketch = base.join("sketch");
    let libs_root = base.join("libraries");
    let radiolib = libs_root.join("RadioLib");
    let sx78_dir = radiolib.join("src").join("modules").join("SX1278");
    let sx7x_dir = radiolib.join("src").join("modules").join("SX127x");
    let ex_dir = radiolib
        .join("examples")
        .join("SX127x")
        .join("SX127x_Receive_Interrupt");
    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(&sx78_dir).unwrap();
    fs::create_dir_all(&sx7x_dir).unwrap();
    fs::create_dir_all(&ex_dir).unwrap();

    fs::write(
        radiolib.join("library.properties"),
        "name=RadioLib\nversion=8.0.0\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("RadioLib.h"),
        "#include \"TypeDef.h\"\n#include \"modules/SX1278/SX1278.h\"\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("TypeDef.h"),
        "struct ConfigLoRa_t {\n  float freq = 434.0;\n  float bw = 125.0;\n  uint8_t sf = 9;\n  uint8_t cr = 7;\n  uint8_t syncWord = 0x12;\n  int8_t power = 10;\n  uint16_t preambleLength = 8;\n  uint8_t gain = 0;\n};\n",
    )
    .unwrap();
    fs::write(
        sx7x_dir.join("SX127x.h"),
        "class SX127x {\npublic:\n  /// Set interrupt callback for packet events\n  void setIrqAction(void (*func)(void));\n  void clearIrqAction();\n  int16_t setFrequency(float freq);\n  int16_t setSyncWord(uint8_t syncWord);\n};\n",
    )
    .unwrap();
    fs::write(
        sx78_dir.join("SX1278.h"),
        "#include \"../SX127x/SX127x.h\"\nclass SX1278 : public SX127x {\npublic:\n  /// Initialize SX1278 LoRa modem using ConfigLoRa_t\n  int16_t begin(const ConfigLoRa_t& cfg);\n};\n",
    )
    .unwrap();
    fs::write(
        ex_dir.join("SX127x_Receive_Interrupt.ino"),
        "#include <RadioLib.h>\nSX1278 radio = new Module(10, 2, 9, 3);\nvoid setFlag(void) {}\nvoid setup() {\n  ConfigLoRa_t cfg;\n  cfg.freq = 868.0;\n  cfg.sf = 9;\n  int state = radio.begin(cfg);\n  radio.setIrqAction(setFlag);\n}\n",
    )
    .unwrap();

    fs::write(
        sketch.join("radio_manager.cpp"),
        "#include <RadioLib.h>\nvoid onRx();\nvoid setupRadio() {\n  int state = radio.begin(868.0, 125.0, 9, 7, 0x12, 10, 8);\n  radio.setPacketReceivedAction(onRx);\n}\n",
    )
    .unwrap();

    let raw_logs = "\
/home/user/.cache/flashcode/staging/main/radio_manager.cpp:4:21: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'\n\
/home/user/.cache/flashcode/staging/main/radio_manager.cpp:5:9: error: 'class SX1278' has no member named 'setPacketReceivedAction'\n";

    let ctx = build_repair_context_with_roots_impl(
        &sketch,
        Some("esp32:esp32:esp32"),
        raw_logs,
        &[libs_root],
        false,
        None,
    );

    let pack = ctx.context_pack.as_ref().expect("context_pack present");
    assert_eq!(pack.diagnostics.len(), 2);
    // Overlapping source lines 4 & 5 are consolidated into 1 range
    assert_eq!(pack.source_ranges.len(), 1);
    assert!(pack
        .api_signatures
        .iter()
        .any(|s| s.declaration.contains("ConfigLoRa_t")));
    assert_eq!(pack.dependent_types.len(), 1);
    assert_eq!(pack.dependent_types[0].name, "ConfigLoRa_t");
    assert!(pack.dependent_types[0]
        .fields
        .iter()
        .any(|f| f.name == "freq" && f.field_type == "float"));
    assert_eq!(pack.replacement_hints.len(), 1);
    assert_eq!(
        pack.replacement_hints[0].removed_symbol,
        "setPacketReceivedAction"
    );
    assert_eq!(
        pack.replacement_hints[0].suggestions[0].symbol,
        "setIrqAction"
    );
    assert_eq!(pack.example_snippets.len(), 1);
    assert!(pack.example_snippets[0].snippet.contains("ConfigLoRa_t"));
    assert!(pack.example_snippets[0].snippet.contains("setIrqAction"));

    // Verify priority ordering in prompt_context: diagnostics -> source -> signature -> dependent types -> hints -> examples -> libraries
    let diag_pos = ctx.prompt_context.find("## 1. Exact Diagnostics").unwrap();
    let src_pos = ctx
        .prompt_context
        .find("## 2. Failing Source Range")
        .unwrap();
    let sig_pos = ctx
        .prompt_context
        .find("## 3. Candidate / Authoritative API Signatures")
        .unwrap();
    let dep_pos = ctx
        .prompt_context
        .find("## 4. Dependent Type Fields")
        .unwrap();
    let hint_pos = ctx
        .prompt_context
        .find("## 5. Removed-Symbol Replacement Hints")
        .unwrap();
    let ex_pos = ctx
        .prompt_context
        .find("## 6. Installed Library Usage Examples")
        .unwrap();
    let lib_pos = ctx
        .prompt_context
        .find("## 7. Installed / Used Libraries")
        .unwrap();
    assert!(diag_pos < src_pos);
    assert!(src_pos < sig_pos);
    assert!(sig_pos < dep_pos);
    assert!(dep_pos < hint_pos);
    assert!(hint_pos < ex_pos);
    assert!(ex_pos < lib_pos);

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn context_pack_enforces_hard_token_budget_and_omits_low_priority_sections_first() {
    let base = unique_temp_dir("flashcode_budget_pack");
    let sketch = base.join("sketch");
    let libs_root = base.join("libraries");
    let radiolib = libs_root.join("RadioLib");
    let sx_dir = radiolib.join("src").join("modules").join("SX1278");
    let ex_dir = radiolib.join("examples").join("Basic");
    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(&sx_dir).unwrap();
    fs::create_dir_all(&ex_dir).unwrap();

    fs::write(
        radiolib.join("library.properties"),
        "name=RadioLib\nversion=8.0.0\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("RadioLib.h"),
        "#include \"modules/SX1278/SX1278.h\"\n",
    )
    .unwrap();
    fs::write(
        sx_dir.join("SX1278.h"),
        "struct ConfigLoRa_t {\n  float freq = 434.0;\n  float bw = 125.0;\n  uint8_t sf = 9;\n};\nclass SX1278 {\npublic:\n  int16_t begin(const ConfigLoRa_t& cfg);\n};\n",
    )
    .unwrap();
    fs::write(
        ex_dir.join("Basic.ino"),
        "#include <RadioLib.h>\nvoid setup() {\n  ConfigLoRa_t cfg;\n  cfg.freq = 868.0;\n  radio.begin(cfg);\n  // padding comment to inflate example tokens\n  // padding comment 2\n}\n",
    )
    .unwrap();
    fs::write(
        sketch.join("radio_manager.cpp"),
        "#include <RadioLib.h>\nvoid setupRadio() {\n  int state = radio.begin(868.0);\n}\n",
    )
    .unwrap();

    let raw_logs =
        "radio_manager.cpp:3:21: error: no matching function for call to 'SX1278::begin(double)'\n";
    let tight = build_repair_context_with_roots_impl(
        &sketch,
        Some("esp32:esp32:esp32"),
        raw_logs,
        &[libs_root],
        false,
        Some(140),
    );

    let pack = tight.context_pack.as_ref().unwrap();
    assert!(pack.estimated_tokens <= pack.token_budget);
    assert!(pack.included_sections.contains(&"diagnostics".to_string()));
    assert!(pack.omitted_sections.contains(&"libraries".to_string()));
    assert!(!tight
        .prompt_context
        .contains("## 7. Installed / Used Libraries"));

    let _ = fs::remove_dir_all(&base);
}
