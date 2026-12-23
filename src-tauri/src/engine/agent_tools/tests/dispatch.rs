// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::create_temp_sketch_dir;
use crate::engine::agent_tools::execute_agent_tool_with_context;
use crate::state::AppState;
use std::fs;

#[tokio::test]
async fn discovery_tools_find_files_symbols_and_suggest_candidates() {
    let root = create_temp_sketch_dir("discovery_tools");
    let root_str = root.to_string_lossy().to_string();
    fs::write(
        root.join("radio_manager.cpp"),
        "#include \"SX1278.h\"\nclass SX1278 {\n public:\n  int begin(float freq);\n};\n",
    )
    .unwrap();
    fs::write(root.join("notes.txt"), "radio setup\n").unwrap();

    let state = AppState::new();

    let found = execute_agent_tool_with_context(
        &state,
        "find_files",
        r#"{"pattern":"radio_*.cpp","scope":"workspace"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let files = found.output["files"].as_array().unwrap();
    assert_eq!(files.len(), 1);
    assert!(files[0]["path"]
        .as_str()
        .unwrap()
        .ends_with("radio_manager.cpp"));

    let symbol = execute_agent_tool_with_context(
        &state,
        "find_symbol",
        r#"{"symbol":"SX1278::begin","scope":"workspace"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let matches = symbol.output["matches"].as_array().unwrap();
    assert!(!matches.is_empty());
    assert!(matches.iter().any(|m| m["snippet"]
        .as_str()
        .unwrap_or("")
        .contains("begin(float freq)")));

    let missing = execute_agent_tool_with_context(
        &state,
        "read_file",
        r#"{"path":"wrong/dir/radio_manager.cpp"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await;
    let error = missing.expect_err("missing path must return a diagnostic error");
    assert!(error.contains("Closest matches"));
    assert!(error.contains("radio_manager.cpp"));
    assert!(error.contains("find_files"));
}

#[tokio::test]
async fn execute_list_search_read_and_propose_edit() {
    let root = create_temp_sketch_dir("exec_tools");
    let root_str = root.to_string_lossy().to_string();
    fs::write(
        root.join("main.ino"),
        "#include <Arduino.h>\nvoid setup() {\n  Serial.begin(115200);\n}\nvoid loop() {}\n",
    )
    .unwrap();
    fs::write(root.join("sensor.h"), "#define SENSOR_PIN 4\n").unwrap();
    fs::write(root.join("ignore.bin"), "binary").unwrap();

    let state = AppState::new();
    let listed = execute_agent_tool_with_context(
        &state,
        "list_workspace_files",
        "{}",
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let files = listed.output["files"].as_array().unwrap();
    assert_eq!(files.len(), 2);

    let searched = execute_agent_tool_with_context(
        &state,
        "search_workspace",
        r#"{"query":"SENSOR_PIN"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(searched.output["matches"].as_array().unwrap().len(), 1);

    let read = execute_agent_tool_with_context(
        &state,
        "read_file",
        r#"{"path":"main.ino","start_line":2,"end_line":3}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert!(read.output["content"]
        .as_str()
        .unwrap()
        .contains("Serial.begin"));

    let many_lines: String = (1..=150)
        .map(|i| format!("int v{} = {};", i, i))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(root.join("big.h"), many_lines).unwrap();
    let bounded = execute_agent_tool_with_context(
        &state,
        "read_file",
        r#"{"path":"big.h"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(bounded.output["truncated"], true);
    assert_eq!(bounded.output["endLine"], 120);
    assert_eq!(bounded.output["nextStartLine"], 121);

    let scoped_search = execute_agent_tool_with_context(
        &state,
        "search_workspace",
        r#"{"query":"v145","path":"big.h"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let scoped_matches = scoped_search.output["matches"].as_array().unwrap();
    assert_eq!(scoped_matches.len(), 1);
    assert_eq!(scoped_matches[0]["line"], 145);

    let staged = execute_agent_tool_with_context(
        &state,
        "propose_file_edit",
        r##"{"path":"sensor.h","new_content":"#define SENSOR_PIN 5\n","summary":"Update pin"}"##,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(staged.output["staged"], true);
    assert_eq!(
        fs::read_to_string(root.join("sensor.h")).unwrap(),
        "#define SENSOR_PIN 4\n"
    );

    let applied = execute_agent_tool_with_context(
        &state,
        "propose_file_edit",
        r##"{"path":"sensor.h","new_content":"#define SENSOR_PIN 5\n","summary":"Update pin","auto_apply":true}"##,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(applied.output["applied"], true);
    assert_eq!(
        fs::read_to_string(root.join("sensor.h")).unwrap(),
        "#define SENSOR_PIN 5\n"
    );

    let hw_err =
        execute_agent_tool_with_context(&state, "upload_sketch", "{}", &root_str, None, None, None)
            .await;
    assert!(hw_err.is_err());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn set_target_board_resolves_exact_variant_and_rejects_uninstalled() {
    use crate::engine::agent_tools::envelope::build_tool_result_envelope;
    use crate::engine::agent_tools::handlers::resolve_target_board_from_list;
    use crate::engine::toolchain::BoardInfo;

    let boards = vec![
        BoardInfo {
            name: "Arduino Uno".into(),
            fqbn: "arduino:avr:uno".into(),
            architecture: "avr".into(),
            family: Some("Arduino".into()),
            platform_name: None,
            platform_id: Some("arduino:avr".into()),
            is_installed: Some(true),
        },
        BoardInfo {
            name: "ESP32 Dev Module".into(),
            fqbn: "esp32:esp32:esp32".into(),
            architecture: "esp32".into(),
            family: Some("ESP32".into()),
            platform_name: None,
            platform_id: Some("esp32:esp32".into()),
            is_installed: Some(true),
        },
        BoardInfo {
            name: "AI Thinker ESP32-CAM".into(),
            fqbn: "esp32:esp32:esp32cam".into(),
            architecture: "esp32".into(),
            family: Some("ESP32".into()),
            platform_name: None,
            platform_id: Some("esp32:esp32".into()),
            is_installed: Some(true),
        },
        BoardInfo {
            name: "Raspberry Pi Pico".into(),
            fqbn: "rp2040:rp2040:rpipico".into(),
            architecture: "rp2040".into(),
            family: Some("RP2040".into()),
            platform_name: None,
            platform_id: Some("rp2040:rp2040".into()),
            is_installed: Some(false),
        },
    ];

    let cam = resolve_target_board_from_list(
        &boards,
        "esp32-cam",
        Some("arduino:avr:uno"),
        Some("camera sketch"),
    );
    assert_eq!(cam["switched"], true);
    assert_eq!(cam["fqbn"], "esp32:esp32:esp32cam");
    assert_eq!(cam["previousFqbn"], "arduino:avr:uno");
    let cam_env = build_tool_result_envelope("set_target_board", &cam);
    assert!(cam_env.ok);
    assert!(cam_env.summary.contains("AI Thinker ESP32-CAM"));

    // Must not silently substitute ESP32 Dev Module when ESP32-S3 is missing.
    let missing_s3 = resolve_target_board_from_list(&boards, "esp32:esp32:esp32s3", None, None);
    assert_eq!(missing_s3["switched"], false);
    assert_eq!(missing_s3["installed"], false);
    let miss_env = build_tool_result_envelope("set_target_board", &missing_s3);
    assert!(!miss_env.ok);

    let uninstalled = resolve_target_board_from_list(&boards, "rp2040:rp2040:rpipico", None, None);
    assert_eq!(uninstalled["switched"], false);
    assert_eq!(uninstalled["installed"], false);
    assert_eq!(uninstalled["platformId"], "rp2040:rp2040");
}

#[tokio::test]
async fn query_attachment_chunks_tool_is_capped_and_labelled() {
    let root = create_temp_sketch_dir("attach_tool");
    let root_str = root.to_string_lossy().to_string();
    let datasheet = root.join("peripheral.md");
    fs::write(
        &datasheet,
        "SPI clock uses GPIO21 at f_max = 40 MHz, controlled by register 0x3A.\n\
         I2C SDA is GPIO22 with a 4.7k pull-up.\n",
    )
    .unwrap();

    let state = AppState::new();
    state
        .attachments
        .process_attachment(datasheet.to_string_lossy().to_string())
        .expect("index datasheet");

    let res = execute_agent_tool_with_context(
        &state,
        "query_attachment_chunks",
        r#"{"query":"SPI clock GPIO21 register 0x3A","top_k":99}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("query tool");
    assert!(res.success);
    let excerpts = res.output["excerpts"].as_array().unwrap();
    assert!(!excerpts.is_empty());
    assert!(excerpts.len() <= 4, "tool must cap excerpts at 4");
    assert_eq!(res.output["maxExcerpts"], 4);
    assert!(res.output["formatted"]
        .as_str()
        .unwrap()
        .contains("[Source: peripheral.md]"));

    let zero_hit = execute_agent_tool_with_context(
        &state,
        "query_attachment_chunks",
        r#"{"query":"ZZZ_NONEXISTENT_REGISTER_999"}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("zero-hit query");
    assert_eq!(zero_hit.output["count"], 0);

    let _ = fs::remove_dir_all(&root);
}
