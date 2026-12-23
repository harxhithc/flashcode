// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::create_temp_sketch_dir;
use crate::engine::agent_tools::{
    agent_tool_definitions, anthropic_tools_schema, anthropic_tools_schema_for,
    build_tool_result_envelope, handlers, openai_tools_schema, openai_tools_schema_for,
};
use std::fs;

#[test]
fn tool_schemas_serialize_for_openai_and_anthropic() {
    let defs = agent_tool_definitions();
    assert_eq!(defs.len(), 19);

    let openai = openai_tools_schema();
    assert_eq!(openai.len(), 19);
    assert_eq!(openai[0]["type"], "function");
    assert!(openai[0]["function"]["name"].is_string());
    assert!(openai[0]["function"]["parameters"].is_object());

    let anthropic = anthropic_tools_schema();
    assert_eq!(anthropic.len(), 19);
    assert!(anthropic[0]["name"].is_string());
    assert!(anthropic[0]["input_schema"].is_object());

    let subset = vec![
        "read_file".to_string(),
        "find_symbol".to_string(),
        "apply_patch".to_string(),
        "compile_active_sketch".to_string(),
        "get_compile_diagnostics".to_string(),
    ];
    let filtered_openai = openai_tools_schema_for(Some(&subset));
    assert_eq!(filtered_openai.len(), 5);
    let filtered_anth = anthropic_tools_schema_for(Some(&subset));
    assert_eq!(filtered_anth.len(), 5);
}

#[test]
fn library_api_examples_and_migration_resolve_radiolib_v8_changes() {
    let base = create_temp_sketch_dir("phase3_libs");
    let libs_root = base.join("libraries");
    let radiolib = libs_root.join("RadioLib");
    let sx78_dir = radiolib.join("src").join("modules").join("SX1278");
    let sx7x_dir = radiolib.join("src").join("modules").join("SX127x");
    let ex_dir = radiolib.join("examples").join("SX127x");
    fs::create_dir_all(&sx78_dir).unwrap();
    fs::create_dir_all(&sx7x_dir).unwrap();
    fs::create_dir_all(&ex_dir).unwrap();

    fs::write(
        radiolib.join("library.properties"),
        "name=RadioLib\nversion=8.0.0\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("CHANGELOG.md"),
        "# Changelog\n## v8.0.0\n- Breaking: Replaced setPacketReceivedAction with setIrqAction.\n- SX1278::begin now accepts ConfigLoRa_t.\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("TypeDef.h"),
        "struct ConfigLoRa_t {\n  float freq = 434.0;\n  float bw = 125.0;\n  uint8_t sf = 9;\n};\n",
    )
    .unwrap();
    fs::write(
        sx7x_dir.join("SX127x.h"),
        "class SX127x {\npublic:\n  /// Set generic interrupt handler\n  void setIrqAction(void (*func)(void));\n  void clearIrqAction();\n};\n",
    )
    .unwrap();
    fs::write(
        sx78_dir.join("SX1278.h"),
        "#include \"../SX127x/SX127x.h\"\nclass SX1278 : public SX127x {\npublic:\n  /// Initialize SX1278 LoRa modem\n  int16_t begin(const ConfigLoRa_t& cfg);\n};\n",
    )
    .unwrap();
    fs::write(
        ex_dir.join("Receive_Interrupt.ino"),
        "#include <RadioLib.h>\nvoid onIrq() {}\nvoid setup() {\n  ConfigLoRa_t cfg;\n  cfg.freq = 868.0;\n  radio.begin(cfg);\n  radio.setIrqAction(onIrq);\n}\n",
    )
    .unwrap();

    let api_res = handlers::library_api_with_roots(
        serde_json::json!({
            "library": "RadioLib",
            "class_name": "SX1278",
        }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("library_api succeeds");
    assert_eq!(api_res["library"], "RadioLib");
    assert_eq!(api_res["version"], "8.0.0");
    let methods = api_res["methods"].as_array().unwrap();
    assert!(methods.iter().any(|m| m["symbol"] == "begin"
        && m["signature"]
            .as_str()
            .unwrap_or("")
            .contains("ConfigLoRa_t")));
    assert!(methods.iter().any(|m| m["symbol"] == "setIrqAction"));
    let dep_types = api_res["dependentTypes"].as_array().unwrap();
    assert_eq!(dep_types[0]["name"], "ConfigLoRa_t");
    let fields = dep_types[0]["fields"].as_array().unwrap();
    assert!(fields.iter().any(|f| f["name"] == "freq"));
    assert!(fields.iter().any(|f| f["name"] == "sf"));

    let ex_res = handlers::library_examples_with_roots(
        serde_json::json!({
            "library": "RadioLib",
            "query": "ConfigLoRa_t setIrqAction",
        }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("library_examples succeeds");
    let ex_matches = ex_res["matches"].as_array().unwrap();
    assert_eq!(ex_matches.len(), 1);
    assert!(ex_matches[0]["snippet"]
        .as_str()
        .unwrap()
        .contains("setIrqAction"));

    let mig_res = handlers::library_migration_with_roots(
        serde_json::json!({
            "library": "RadioLib",
            "symbol": "SX1278::setPacketReceivedAction",
            "from_version": "7.1.2",
        }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("library_migration succeeds");
    let reps = mig_res["replacements"].as_array().unwrap();
    assert!(reps.iter().any(|r| r["replacement"] == "setIrqAction"));
    assert!(!mig_res["releaseNotes"].as_array().unwrap().is_empty());

    // Phase 3: library_api also returns inline migration replacements for removed symbols
    let api_inline_mig = handlers::library_api_with_roots(
        serde_json::json!({
            "library": "RadioLib",
            "symbol": "SX1278::setPacketReceivedAction",
            "from_version": "7.1.2",
        }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("library_api with removed symbol succeeds");
    let inline_reps = api_inline_mig["replacements"].as_array().unwrap();
    assert!(inline_reps
        .iter()
        .any(|r| r["replacement"] == "setIrqAction"));
    assert!(!api_inline_mig["releaseNotes"]
        .as_array()
        .unwrap()
        .is_empty());
    let env = build_tool_result_envelope("library_api", &api_inline_mig);
    assert!(env.summary.contains("migration replacement"));

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn read_file_resolves_library_prefixed_paths_and_library_api_surfaces_unit_macros() {
    let base = create_temp_sketch_dir("lib_prefixed_read");
    let sketch = base.join("sketch");
    let libs_root = base.join("libraries");
    let radiolib = libs_root.join("RadioLib");
    let sx7x_dir = radiolib.join("src").join("modules").join("SX127x");
    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(&sx7x_dir).unwrap();

    fs::write(
        radiolib.join("library.properties"),
        "name=RadioLib\nversion=8.0.0\n",
    )
    .unwrap();
    fs::write(
        radiolib.join("src").join("TypeDef.h"),
        "#define RADIOLIB_UNIT_KILO (1000UL)\n#define RADIOLIB_UNIT_MEGA (1000000UL)\nstruct ConfigLoRa_t {\n  uint32_t freq = 434.0 * RADIOLIB_UNIT_MEGA;\n  uint32_t bw = 125.0 * RADIOLIB_UNIT_KILO;\n};\n",
    )
    .unwrap();
    fs::write(
        sx7x_dir.join("SX1278.h"),
        "#include \"../../TypeDef.h\"\nclass SX1278 {\npublic:\n  int16_t begin(const ConfigLoRa_t& cfg);\n};\n",
    )
    .unwrap();

    let exact_prefixed = handlers::read_file_with_roots(
        &sketch,
        serde_json::json!({ "path": "RadioLib/src/modules/SX127x/SX1278.h" }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("read_file must resolve <LibraryName>/<relpath>");
    assert_eq!(
        exact_prefixed["path"],
        "RadioLib/src/modules/SX127x/SX1278.h"
    );
    assert!(exact_prefixed["content"]
        .as_str()
        .unwrap()
        .contains("class SX1278"));

    let without_src = handlers::read_file_with_roots(
        &sketch,
        serde_json::json!({ "path": "RadioLib/modules/SX127x/SX1278.h" }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("read_file must also resolve <LibraryName>/<relpath-without-src>");
    assert!(without_src["content"]
        .as_str()
        .unwrap()
        .contains("ConfigLoRa_t"));

    let traversal = handlers::read_file_with_roots(
        &sketch,
        serde_json::json!({ "path": "RadioLib/../secret.txt" }),
        std::slice::from_ref(&libs_root),
        false,
    );
    assert!(traversal.is_err(), "parent traversal must be rejected");

    let api_res = handlers::library_api_with_roots(
        serde_json::json!({
            "library": "RadioLib",
            "class_name": "SX1278",
        }),
        std::slice::from_ref(&libs_root),
        false,
    )
    .expect("library_api succeeds");
    let dep_types = api_res["dependentTypes"].as_array().unwrap();
    let macros = dep_types[0]["macroDefinitions"].as_array().unwrap();
    assert!(macros.iter().any(|m| m["name"] == "RADIOLIB_UNIT_MEGA"));
    assert!(macros.iter().any(|m| m["name"] == "RADIOLIB_UNIT_KILO"));

    let _ = fs::remove_dir_all(&base);
}
