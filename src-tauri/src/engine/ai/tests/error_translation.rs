use super::super::*;

#[tokio::test]
async fn translate_error_detects_esp32_board_mismatch_and_missing_library() {
    let engine = AiEngine::new();
    let res = engine
        .translate_error(ErrorTranslationRequest {
            error_trace: "main.ino:11:10: fatal error: WiFi.h: No such file or directory".into(),
            code_snippet: "#include <WiFi.h>".into(),
            board: "arduino:avr:uno".into(),
        })
        .await;
    assert_eq!(res.action_kind.as_deref(), Some("switch_board"));
    assert_eq!(res.action_target.as_deref(), Some("esp32:esp32:esp32"));
    assert_eq!(res.line_number, Some(11));

    let lib_res = engine
        .translate_error(ErrorTranslationRequest {
            error_trace: "main.ino:5:10: fatal error: ArduinoJson.h: No such file or directory"
                .into(),
            code_snippet: "#include <ArduinoJson.h>".into(),
            board: "esp32:esp32:esp32".into(),
        })
        .await;
    assert_eq!(lib_res.action_kind.as_deref(), Some("install_library"));
    assert_eq!(lib_res.action_target.as_deref(), Some("ArduinoJson"));

    let core_res = engine
        .translate_error(ErrorTranslationRequest {
            error_trace:
                "Error during build: Platform 'esp32:esp32' not found: platform not installed"
                    .into(),
            code_snippet: String::new(),
            board: "esp32:esp32:esp32doit-devkit-v1".into(),
        })
        .await;
    assert_eq!(core_res.action_kind.as_deref(), Some("install_core"));
    assert_eq!(core_res.action_target.as_deref(), Some("esp32:esp32"));
    assert_eq!(
        core_res.action_label.as_deref(),
        Some("Install esp32:esp32 Core")
    );
}

#[tokio::test]
async fn translate_error_resolves_tinygps_plus_plus_and_windows_paths() {
    let engine = AiEngine::new();
    let res = engine
        .translate_error(ErrorTranslationRequest {
            error_trace:
                r#"C:\Users\dev\lora_spotter\gps_manager.h:17:10: fatal error: TinyGPS++.h: No such file or directory"#
                    .into(),
            code_snippet: "#include <TinyGPS++.h>".into(),
            board: "esp32:esp32:esp32".into(),
        })
        .await;
    assert_eq!(res.action_kind.as_deref(), Some("install_library"));
    assert_eq!(res.action_target.as_deref(), Some("TinyGPSPlus"));
    assert_eq!(res.action_label.as_deref(), Some("Install TinyGPSPlus"));
    assert_eq!(res.line_number, Some(17));
    assert_eq!(res.file_name.as_deref(), Some("gps_manager.h"));
}

#[tokio::test]
async fn translate_error_surfaces_radiolib_api_mismatch_and_real_file_location() {
    let engine = AiEngine::new();
    let trace = "/home/user/.cache/flashcode/staging/main/radio_manager.cpp:47:29: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'\n/home/user/.cache/flashcode/staging/main/radio_manager.cpp:63:12: error: 'class SX1278' has no member named 'setPacketReceivedAction'";
    let res = engine
        .translate_error(ErrorTranslationRequest {
            error_trace: trace.into(),
            code_snippet: String::new(),
            board: "esp32:esp32:esp32".into(),
        })
        .await;
    assert_eq!(res.file_name.as_deref(), Some("radio_manager.cpp"));
    assert_eq!(res.line_number, Some(47));
    assert!(res.explanation.contains("SX1278::begin"));
    assert_eq!(res.action_kind.as_deref(), Some("info"));
}
