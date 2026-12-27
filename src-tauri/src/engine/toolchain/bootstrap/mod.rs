mod managed_config;
mod starter_libs;
mod startup;
mod status;

#[cfg(test)]
mod tests;

pub use managed_config::ensure_managed_arduino_config;
pub(crate) use managed_config::parse_existing_additional_urls;
pub use starter_libs::{seed_starter_libraries, seed_starter_libraries_to};
pub use startup::bootstrap_on_startup;
pub use status::{
    check_core_for_upload, ensure_core_for_fqbn, get_installed_core_ids,
    get_installed_core_ids_cached, get_installed_cores_cached, get_toolchain_status,
    CoreProvisionMode, CoreUploadCheck, UPLOAD_STOPPED_PREFIX,
};

use crate::engine::platform::managed_arduino_config_path;
use crate::engine::process::ProcessCancel;
use crate::engine::toolchain::cores;
use crate::engine::toolchain::state::ToolchainRuntimeState;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

pub(super) fn starter_libs_marker_path() -> PathBuf {
    managed_arduino_config_path()
        .parent()
        .map(|p| p.join(".starter-libs-v2"))
        .unwrap_or_else(|| PathBuf::from(".starter-libs-v2"))
}

pub(super) async fn provision_core_with_events(
    state: Arc<ToolchainRuntimeState>,
    core_id: &str,
    app: Option<&AppHandle>,
    installing_msg: &str,
    cancel: &ProcessCancel,
) -> Result<(), String> {
    state.set_provisioning_core(Some(core_id.to_string()));
    emit_bootstrap_event(app, "installing-core", Some(core_id), installing_msg);
    let res = cores::install_or_update_core(
        Arc::clone(&state),
        core_id.to_string(),
        None,
        app,
        None,
        None,
        false,
        cancel,
    )
    .await;
    state.set_provisioning_core(None);
    res
}

pub const DEFAULT_BOARD_URLS: &[&str] = &[
    "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
    "https://arduino.esp8266.com/stable/package_esp8266com_index.json",
    "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json",
    "https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainStatus {
    pub arduino_cli_available: bool,
    pub arduino_cli_path: String,
    pub ccache_available: bool,
    pub clangd_available: bool,
    pub installed_cores: Vec<String>,
    pub starter_libraries_seeded: bool,
    pub air_gapped_mode: bool,
    pub needs_starter_core: bool,
    pub provisioning_core: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainBootstrapEvent {
    pub stage: String,
    pub core_id: Option<String>,
    pub message: String,
}

pub(super) fn emit_bootstrap_event(
    app: Option<&AppHandle>,
    stage: &str,
    core_id: Option<&str>,
    message: &str,
) {
    if let Some(a) = app {
        let _ = a.emit(
            "toolchain-bootstrap-progress",
            ToolchainBootstrapEvent {
                stage: stage.to_string(),
                core_id: core_id.map(ToString::to_string),
                message: message.to_string(),
            },
        );
    }
}
