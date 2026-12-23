use super::{
    emit_bootstrap_event, provision_core_with_events, starter_libs_marker_path, ToolchainStatus,
};
use crate::engine::http::load_policy_async;
use crate::engine::perf_trace;
use crate::engine::platform::{is_arduino_cli_available, resolve_arduino_cli, resolve_ccache};
use crate::engine::process::{run_captured, ProcessCancel, ProcessSpec};
use crate::engine::toolchain::cores::{self, BoardCoreInfo};
use crate::engine::toolchain::state::{
    compute_core_inventory_fingerprint, InstalledCoreCache, ToolchainRuntimeState,
};
use serde_json::json;
use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

async fn fetch_installed_cores(cli_path: &Path) -> Result<Vec<BoardCoreInfo>, String> {
    perf_trace::event("bootstrap.core_list_spawn", "compile", json!({}));
    let out = run_captured(
        ProcessSpec::arduino_cli(cli_path)
            .args(["core", "list", "--format", "json"])
            .timeout(Duration::from_secs(30)),
    )
    .await
    .map_err(|e| format!("Failed to run arduino-cli core list: {}", e))?;
    if !out.success {
        let stderr = out.stderr.trim();
        return Err(if stderr.is_empty() {
            format!(
                "arduino-cli core list failed with status {:?}",
                out.exit_code
            )
        } else {
            stderr.to_string()
        });
    }
    Ok(cores::parse_core_list_and_search_json(&out.stdout, ""))
}

pub(super) async fn get_installed_cores_cached_with<F, Fut>(
    state: &ToolchainRuntimeState,
    cli_path: &Path,
    available: bool,
    fetcher: F,
) -> Result<Vec<BoardCoreInfo>, String>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Vec<BoardCoreInfo>, String>>,
{
    if !available {
        return Err("arduino-cli runtime is unavailable.".to_string());
    }
    let fp = compute_core_inventory_fingerprint(cli_path);
    if let Ok(guard) = state.installed_cores_cache.lock() {
        if let Some(ref cached) = *guard {
            if cached.fingerprint == fp {
                perf_trace::event(
                    "bootstrap.core_list_cache",
                    "compile",
                    json!({ "hit": true }),
                );
                return Ok(cached.cores.clone());
            }
        }
    }

    let _single_flight = state.core_list_lock.lock().await;
    let fp = compute_core_inventory_fingerprint(cli_path);
    if let Ok(guard) = state.installed_cores_cache.lock() {
        if let Some(ref cached) = *guard {
            if cached.fingerprint == fp {
                perf_trace::event(
                    "bootstrap.core_list_cache",
                    "compile",
                    json!({ "hit": true }),
                );
                return Ok(cached.cores.clone());
            }
        }
    }

    // Do not cache transient CLI failures: fail-closed callers must never confuse
    // an error with "zero cores installed".
    let cores = fetcher().await?;
    if let Ok(mut guard) = state.installed_cores_cache.lock() {
        *guard = Some(InstalledCoreCache {
            fingerprint: fp,
            cores: cores.clone(),
        });
    }
    Ok(cores)
}

pub async fn get_installed_cores_cached(
    state: &ToolchainRuntimeState,
) -> Result<Vec<BoardCoreInfo>, String> {
    let available = is_arduino_cli_available();
    let cli = resolve_arduino_cli();
    get_installed_cores_cached_with(state, &cli, available, || fetch_installed_cores(&cli)).await
}

pub async fn get_installed_core_ids_cached(
    state: &ToolchainRuntimeState,
) -> Result<Vec<String>, String> {
    get_installed_cores_cached(state)
        .await
        .map(|cores| cores.into_iter().map(|c| c.id).collect())
}

pub async fn get_installed_core_ids() -> Vec<String> {
    if !is_arduino_cli_available() {
        return Vec::new();
    }
    let cli = resolve_arduino_cli();
    fetch_installed_cores(&cli)
        .await
        .map(|cores| cores.into_iter().map(|c| c.id).collect())
        .unwrap_or_default()
}

pub async fn get_toolchain_status(state: &ToolchainRuntimeState) -> ToolchainStatus {
    let cli_avail = is_arduino_cli_available();
    let cli_path = resolve_arduino_cli().to_string_lossy().to_string();
    let ccache_avail = resolve_ccache().is_some();
    let clangd_avail = crate::engine::lsp::find_clangd_binary().is_some();
    let installed_cores = if cli_avail {
        get_installed_core_ids_cached(state)
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let air_gapped_mode = load_policy_async().await.air_gapped_mode;
    let starter_libraries_seeded = starter_libs_marker_path().is_file();

    ToolchainStatus {
        arduino_cli_available: cli_avail,
        arduino_cli_path: cli_path,
        ccache_available: ccache_avail,
        clangd_available: clangd_avail,
        needs_starter_core: cli_avail && installed_cores.is_empty(),
        installed_cores,
        starter_libraries_seeded,
        air_gapped_mode,
        provisioning_core: state.current_provisioning_core(),
    }
}

/// Ensures the platform core (`vendor:arch`) for `fqbn` is installed before compiling/uploading.
pub async fn ensure_core_for_fqbn(
    state: Arc<ToolchainRuntimeState>,
    fqbn: &str,
    app: Option<&AppHandle>,
    cancel: &ProcessCancel,
) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("Compilation cancelled.".to_string());
    }
    let parts: Vec<&str> = fqbn.split(':').collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let platform_id = format!("{}:{}", parts[0], parts[1]);
    let installed = get_installed_core_ids_cached(&state).await?;
    if installed.iter().any(|id| id == &platform_id) {
        return Ok(());
    }

    if load_policy_async().await.air_gapped_mode {
        return Err(format!(
            "Board core '{}' is not installed and Air-Gapped Mode blocks online downloads.",
            platform_id
        ));
    }

    if let Some(a) = app {
        let _ = a.emit(
            "compiler-log",
            format!(
                "[Board Setup] Core '{}' is not installed — downloading and installing once...",
                platform_id
            ),
        );
    }
    let res = provision_core_with_events(
        state,
        &platform_id,
        app,
        &format!("Installing required board core '{}'...", platform_id),
        cancel,
    )
    .await;
    match &res {
        Ok(()) => {
            if let Some(a) = app {
                let _ = a.emit(
                    "compiler-log",
                    format!("[Board Setup] Core '{}' ready.", platform_id),
                );
            }
            emit_bootstrap_event(
                app,
                "ready",
                Some(&platform_id),
                &format!("Board core '{}' is ready.", platform_id),
            );
        }
        Err(err) => {
            emit_bootstrap_event(app, "error", Some(&platform_id), err);
        }
    }
    res
}
