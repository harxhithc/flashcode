use super::{ErrorTranslationRequest, ErrorTranslationResponse};

fn extract_location_from_line(line: &str) -> Option<(Option<String>, usize)> {
    let trimmed = line.trim();
    // Match `<path>:<line>[:<col>]:` handling Windows drive letters like `C:\...`
    let (start_idx, prefix_has_drive) = if trimmed.len() >= 3
        && trimmed.as_bytes()[0].is_ascii_alphabetic()
        && trimmed.as_bytes()[1] == b':'
        && (trimmed.as_bytes()[2] == b'\\' || trimmed.as_bytes()[2] == b'/')
    {
        (2, true)
    } else {
        (0, false)
    };

    let rest = &trimmed[start_idx..];
    let colon1 = rest.find(':')?;
    let file_part = &trimmed[..start_idx + colon1];
    let after_file = &rest[colon1 + 1..];
    let line_token = after_file.split(':').next()?.trim();
    let line_num = line_token.parse::<usize>().ok()?;
    if line_num == 0 {
        return None;
    }

    let clean_file = file_part
        .trim()
        .trim_start_matches("In file included from ")
        .trim_start_matches("from ")
        .trim();
    let base = clean_file
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !(prefix_has_drive && s.ends_with(':')))
        .map(|s| {
            // Map staging main.ino back cleanly only as a real basename
            s.to_string()
        });

    Some((base, line_num))
}

fn extract_primary_error_location_and_message(
    error_trace: &str,
) -> (Option<String>, Option<usize>, Option<String>) {
    // Prefer actual `error:` / `fatal error:` lines over `In file included from` or `note:` lines
    for line in error_trace.lines() {
        let lower = line.to_ascii_lowercase();
        let err_marker = lower.find("fatal error:").or_else(|| lower.find("error:"));
        if let Some(idx) = err_marker {
            let loc = extract_location_from_line(line);
            let msg = line[idx..]
                .trim()
                .strip_prefix("fatal error:")
                .or_else(|| line[idx..].trim().strip_prefix("error:"))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            if let Some((file_name, line_num)) = loc {
                return (file_name, Some(line_num), msg);
            }
            if msg.is_some() {
                return (None, None, msg);
            }
        }
    }

    // Fallback to any file:line: match
    for line in error_trace.lines() {
        if let Some((file_name, line_num)) = extract_location_from_line(line) {
            return (file_name, Some(line_num), None);
        }
    }

    (None, None, None)
}

/// Smart Compiler Error Translation: converts cryptic C++ traceback to human explanation
/// and structured remediation actions (board switch, library install, or AI fix).
pub async fn translate_error(req: ErrorTranslationRequest) -> ErrorTranslationResponse {
    let (file_name, line_number, primary_gcc_msg) =
        extract_primary_error_location_and_message(&req.error_trace);

    let missing_platform = req.error_trace.lines().find_map(|line| {
        let marker = "Platform '";
        let idx = line.find(marker)?;
        let rest = &line[idx + marker.len()..];
        let end_quote = rest.find('\'')?;
        let platform_id = rest[..end_quote].trim();
        if rest.contains("not found") && !platform_id.is_empty() {
            Some(platform_id.to_string())
        } else {
            None
        }
    });

    if let Some(platform_id) = missing_platform {
        return ErrorTranslationResponse {
            explanation: format!(
                "Hardware core '{}' is not installed on this machine. Install it to compile for '{}'.",
                platform_id, req.board
            ),
            suggested_fix: format!("Install hardware core '{}' via Board Manager", platform_id),
            line_number,
            file_name,
            action_kind: Some("install_core".to_string()),
            action_target: Some(platform_id.clone()),
            action_label: Some(format!("Install {} Core", platform_id)),
        };
    }

    let missing_header = req.error_trace.lines().find_map(|line| {
        let marker = "fatal error:";
        let idx = line.find(marker)?;
        let rest = &line[idx + marker.len()..];
        let end_colon = rest.find(':')?;
        let header = rest[..end_colon].trim();
        if rest.contains("No such file or directory") && !header.is_empty() {
            Some(header.to_string())
        } else {
            None
        }
    });

    let board_lower = req.board.to_ascii_lowercase();

    if let Some(ref header) = missing_header {
        let h_lower = header.to_ascii_lowercase();
        let is_esp32_header = matches!(
            h_lower.as_str(),
            "wifi.h"
                | "wificlientsecure.h"
                | "httpclient.h"
                | "webserver.h"
                | "preferences.h"
                | "bluetoothserial.h"
                | "bledevice.h"
                | "esp32servo.h"
                | "espmdns.h"
                | "nvs_flash.h"
                | "esp_bt.h"
                | "esp_sleep.h"
                | "esp_wifi.h"
                | "esp_camera.h"
                | "esp_system.h"
                | "esp_now.h"
        ) || h_lower.starts_with("esp_")
            || h_lower.starts_with("freertos/")
            || h_lower.starts_with("driver/");

        if is_esp32_header && !board_lower.contains("esp32") {
            return ErrorTranslationResponse {
                explanation: format!(
                    "Sketch uses ESP32 header '{}', which does not exist on '{}'. Switch the target board to an ESP32 board.",
                    header, req.board
                ),
                suggested_fix: "Select ESP32 Dev Module (esp32:esp32:esp32) as the target board."
                    .to_string(),
                line_number,
                file_name,
                action_kind: Some("switch_board".to_string()),
                action_target: Some("esp32:esp32:esp32".to_string()),
                action_label: Some("Switch to ESP32".to_string()),
            };
        }

        if h_lower.starts_with("esp8266") && !board_lower.contains("esp8266") {
            return ErrorTranslationResponse {
                explanation: format!(
                    "Sketch uses ESP8266 header '{}', which is incompatible with '{}'.",
                    header, req.board
                ),
                suggested_fix: "Select an ESP8266 board (e.g. NodeMCU 1.0) as the target board."
                    .to_string(),
                line_number,
                file_name,
                action_kind: Some("switch_board".to_string()),
                action_target: Some("esp8266:esp8266:nodemcuv2".to_string()),
                action_label: Some("Switch to ESP8266".to_string()),
            };
        }

        if (h_lower.starts_with("pico/") || h_lower.starts_with("hardware/"))
            && !board_lower.contains("rp2040")
        {
            return ErrorTranslationResponse {
                explanation: format!(
                    "Sketch uses RP2040 SDK header '{}', which is incompatible with '{}'.",
                    header, req.board
                ),
                suggested_fix:
                    "Select Raspberry Pi Pico (rp2040:rp2040:rpipico) as the target board."
                        .to_string(),
                line_number,
                file_name,
                action_kind: Some("switch_board".to_string()),
                action_label: Some("Switch to RP2040".to_string()),
                action_target: Some("rp2040:rp2040:rpipico".to_string()),
            };
        }

        if !crate::engine::dependencies::DependencyEngine::is_builtin_core_header(header) {
            let resolved =
                crate::engine::dependencies::DependencyEngine::map_header_to_library_with_resolution(
                    header,
                );
            if !header.contains('/') || resolved.resolved_in_registry {
                let lib_name = resolved.suggested_library;
                return ErrorTranslationResponse {
                    explanation: format!(
                        "Header '{}' could not be found. Install '{}' from the Library Manager or check the include path.",
                        header, lib_name
                    ),
                    suggested_fix: format!("Install library '{}'", lib_name),
                    line_number,
                    file_name,
                    action_kind: Some("install_library".to_string()),
                    action_target: Some(lib_name.clone()),
                    action_label: Some(format!("Install {}", lib_name)),
                };
            }
        }
    }

    let mut explanation = primary_gcc_msg.clone().unwrap_or_else(|| {
        "Compiler encountered an error while building your firmware.".to_string()
    });
    let mut suggested_fix =
        "Click Explain to diagnose and repair this error with Flash Agent.".to_string();

    if req.error_trace.contains("no matching function for call to") {
        let sig = primary_gcc_msg
            .as_deref()
            .unwrap_or("no matching function for call");
        explanation = format!(
            "API mismatch: {}. Installed library version may use a different function signature.",
            sig
        );
        suggested_fix =
            "Update the call arguments to match the installed library header or switch library version in Library Manager."
                .to_string();
    } else if req.error_trace.contains("has no member named") {
        let member = primary_gcc_msg
            .as_deref()
            .unwrap_or("class has no matching member");
        explanation = format!(
            "API mismatch: {}. A method or field name changed in the installed library version.",
            member
        );
        suggested_fix =
            "Check the installed library version in Library Manager or click Explain to update the code for this API."
                .to_string();
    } else if req.error_trace.contains("was not declared in this scope") {
        explanation = primary_gcc_msg.clone().unwrap_or_else(|| {
            "A function, variable, or pin identifier was used before being declared or is unavailable on the selected board.".to_string()
        });
        suggested_fix =
            "Check spelling, function prototypes, or whether the API requires a different target board."
                .to_string();
    } else if req.error_trace.contains("No such file or directory") {
        explanation = primary_gcc_msg.clone().unwrap_or_else(|| {
            "A required C++ header file could not be found by the compiler.".to_string()
        });
        suggested_fix =
            "Verify your #include path, target board, or installed libraries.".to_string();
    } else if req.error_trace.contains("expected ';' before") {
        explanation = "Missing semicolon ';' at the end of a statement.".to_string();
        suggested_fix = "Add a semicolon ';' at the end of the preceding line.".to_string();
    } else if req.error_trace.contains("redefinition of")
        || req.error_trace.contains("multiple definition of")
    {
        explanation = "Duplicate symbol or function definition across sketch files.".to_string();
        suggested_fix =
            "Remove the duplicate definition or add #pragma once include guards.".to_string();
    } else if req.error_trace.contains("undefined reference to") {
        explanation = primary_gcc_msg.clone().unwrap_or_else(|| {
            "Linker could not find the implementation for a declared function or library symbol."
                .to_string()
        });
        suggested_fix =
            "Ensure the corresponding .cpp source file or library is included and compiled with the sketch."
                .to_string();
    } else if req.error_trace.contains("overflowed")
        || req.error_trace.contains("Sketch too big")
        || req.error_trace.contains("exceeds available space")
    {
        explanation =
            "Compiled firmware exceeds the target microcontroller's Flash or IRAM/SRAM memory limit."
                .to_string();
        suggested_fix =
            "Check the Memory tab, move lookup tables to PROGMEM/flash, or select a larger partition scheme."
                .to_string();
    } else if req.error_trace.contains("invalid conversion from") {
        explanation = primary_gcc_msg.clone().unwrap_or_else(|| {
            "Type mismatch in variable assignment or function argument.".to_string()
        });
        suggested_fix =
            "Cast or update the variable/parameter type to match the expected signature."
                .to_string();
    }

    ErrorTranslationResponse {
        explanation,
        suggested_fix,
        line_number,
        file_name,
        action_kind: Some("info".to_string()),
        action_target: None,
        action_label: None,
    }
}
