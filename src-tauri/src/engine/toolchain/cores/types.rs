use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BoardCoreInfo {
    pub id: String,
    pub name: String,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub is_installed: bool,
    pub maintainer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreInstallProgressEvent {
    pub platform_id: String,
    pub stage: String,
    pub message: String,
    pub progress_pct: u8,
}

pub(super) fn core_size_hint(platform_id: &str) -> Option<&'static str> {
    match platform_id.trim() {
        "esp32:esp32" => {
            Some("ESP32 core + Xtensa/RISC-V toolchain is ~500 MB–1 GB and downloaded once.")
        }
        "esp8266:esp8266" => {
            Some("ESP8266 core + Xtensa toolchain is ~250–400 MB and downloaded once.")
        }
        "rp2040:rp2040" => {
            Some("RP2040 core + ARM/RISC-V toolchain is ~300–500 MB and downloaded once.")
        }
        "STMicroelectronics:stm32" => {
            Some("STM32 core + ARM GCC toolchain is ~350–600 MB and downloaded once.")
        }
        _ => None,
    }
}

pub(in crate::engine::toolchain) fn emit_core_progress(
    app: Option<&AppHandle>,
    platform_id: &str,
    stage: &str,
    message: &str,
    pct: u8,
) {
    if let Some(a) = app {
        let _ = a.emit(
            "core-install-progress",
            CoreInstallProgressEvent {
                platform_id: platform_id.to_string(),
                stage: stage.to_string(),
                message: message.to_string(),
                progress_pct: pct,
            },
        );
    }
}
