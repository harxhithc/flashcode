// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use crate::unique_temp_dir;
use flashcode_lib::engine::agent_context::build_repair_context_with_roots_and_budget;
use flashcode_lib::engine::agent_tools::execute_agent_tool_with_context;
use flashcode_lib::state::AppState;
use std::fs;

#[tokio::test]
async fn phase4_radiolib_v8_indirect_include_and_hz_units_integration() {
    let base = unique_temp_dir("radiolib_indirect");
    let sketch = base.join("lora_spotter");
    let libs_root = base.join("libraries");
    let radiolib = libs_root.join("RadioLib");
    let sx78_dir = radiolib.join("src").join("modules").join("SX1278");
    let sx7x_dir = radiolib.join("src").join("modules").join("SX127x");

    fs::create_dir_all(&sketch).unwrap();
    fs::create_dir_all(&sx78_dir).unwrap();
    fs::create_dir_all(&sx7x_dir).unwrap();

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
    let initial_cpp = "#include \"config.h\"\n#include \"radio_manager.h\"\nvoid onRx();\nvoid setupRadio() {\n  int state = radio.begin(LORA_FREQ, LORA_BW, 9, 7, 0x12, 10, 8);\n  radio.setPacketReceivedAction(onRx);\n}\n";
    fs::write(sketch.join("radio_manager.cpp"), initial_cpp).unwrap();

    let raw_logs = format!(
        "{}/radio_manager.cpp:5:25: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'\n\
         {}/radio_manager.cpp:6:9: error: 'class SX1278' has no member named 'setPacketReceivedAction'\n\
         Used library Version Path\n\
         RadioLib 8.0.0 {}",
        sketch.display(),
        sketch.display(),
        radiolib.display()
    );

    // 1. Preflight RepairContext resolves indirect #include "radio_manager.h" -> <RadioLib.h>,
    // ConfigLoRa_t fields, RADIOLIB_UNIT_MEGA / RADIOLIB_UNIT_KILO macros, and setIrqAction hint.
    let repair_ctx = build_repair_context_with_roots_and_budget(
        &sketch,
        Some("esp32:esp32:esp32"),
        &raw_logs,
        std::slice::from_ref(&libs_root),
        None,
    );
    assert!(repair_ctx
        .includes
        .iter()
        .any(|inc| inc.resolved_library.as_deref() == Some("RadioLib")));
    let pack = repair_ctx.context_pack.expect("expected ContextPack");
    let cfg_type = pack
        .dependent_types
        .iter()
        .find(|dt| dt.name == "ConfigLoRa_t")
        .expect("expected ConfigLoRa_t in ContextPack");
    assert!(cfg_type
        .macro_definitions
        .iter()
        .any(|m| m.name == "RADIOLIB_UNIT_MEGA"));
    assert!(cfg_type
        .macro_definitions
        .iter()
        .any(|m| m.name == "RADIOLIB_UNIT_KILO"));
    assert!(pack
        .replacement_hints
        .iter()
        .any(|h| h.removed_symbol == "setPacketReceivedAction"
            && h.suggestions.iter().any(|s| s.symbol == "setIrqAction")));
    assert!(repair_ctx.prompt_context.contains("RADIOLIB_UNIT_MEGA"));
    assert!(repair_ctx.prompt_context.contains("RADIOLIB_UNIT_KILO"));

    // 2. Real tool execution: read_file + apply_patch inside active sketch
    let state = AppState::new();
    let sketch_str = sketch.to_string_lossy().to_string();
    let read_res = execute_agent_tool_with_context(
        &state,
        "read_file",
        r#"{"path":"radio_manager.h"}"#,
        &sketch_str,
        Some("esp32:esp32:esp32"),
        None,
        None,
    )
    .await
    .expect("read_file succeeds");
    assert!(read_res.success);
    assert!(read_res.output["content"]
        .as_str()
        .unwrap()
        .contains("#include <RadioLib.h>"));

    let patch_args = serde_json::json!({
        "path": "radio_manager.cpp",
        "auto_apply": true,
        "summary": "Migrate SX1278::begin to ConfigLoRa_t Hz units and setIrqAction",
        "edits": [
            {
                "old_text": "  int state = radio.begin(LORA_FREQ, LORA_BW, 9, 7, 0x12, 10, 8);\n  radio.setPacketReceivedAction(onRx);",
                "new_text": "  ConfigLoRa_t cfg;\n  cfg.freq = LORA_FREQ * RADIOLIB_UNIT_MEGA;\n  cfg.bw = LORA_BW * RADIOLIB_UNIT_KILO;\n  int state = radio.begin(cfg);\n  radio.setIrqAction(onRx);"
            }
        ]
    });
    let patch_res = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &patch_args.to_string(),
        &sketch_str,
        Some("esp32:esp32:esp32"),
        None,
        None,
    )
    .await
    .expect("apply_patch succeeds");
    assert!(patch_res.success);
    assert_eq!(patch_res.output["applied"], true);

    let disk_cpp = fs::read_to_string(sketch.join("radio_manager.cpp")).unwrap();
    assert!(disk_cpp.contains("RADIOLIB_UNIT_MEGA"));
    assert!(disk_cpp.contains("RADIOLIB_UNIT_KILO"));
    assert!(disk_cpp.contains("setIrqAction(onRx)"));

    let _ = fs::remove_dir_all(&base);
}
