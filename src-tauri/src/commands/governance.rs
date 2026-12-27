use crate::commands::{map_policy_or_err, percent_encode_query_component};
use crate::engine::error::AppError;
use crate::engine::paths::validate_safe_user_path;
use crate::state::AppState;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub fn get_build_edition() -> crate::extensions::BuildEditionInfo {
    crate::extensions::provider().edition_info()
}

#[tauri::command]
pub async fn get_governance_policy() -> Result<crate::engine::policy::GovernancePolicy, AppError> {
    tokio::task::spawn_blocking(crate::engine::policy::load_governance_policy)
        .await
        .map_err(|e| AppError::Io(format!("Failed to load governance policy: {}", e)))
}

#[tauri::command]
pub async fn set_air_gapped_mode(
    enabled: bool,
) -> Result<crate::engine::policy::GovernancePolicy, AppError> {
    tokio::task::spawn_blocking(move || crate::engine::policy::set_user_air_gapped_mode(enabled))
        .await
        .map_err(|e| AppError::Io(format!("Failed to update governance policy: {}", e)))?
        .map_err(|e| map_policy_or_err(e, AppError::Io))
}

#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformUninstallOptions {
    #[serde(default)]
    pub remove_arduino_toolchain: bool,
    #[serde(default)]
    pub extra_secret_keys: Vec<String>,
}

#[tauri::command]
pub async fn get_uninstall_manifest(
    app: AppHandle,
) -> Result<crate::engine::uninstall::UninstallManifest, AppError> {
    let app_handle = app.clone();
    tokio::task::spawn_blocking(move || {
        crate::engine::uninstall::detect_uninstall_manifest_with_app(Some(&app_handle))
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to inspect uninstall manifest: {}", e)))
}

#[tauri::command]
pub async fn get_updater_capabilities(
) -> Result<crate::engine::uninstall::UpdaterCapabilities, AppError> {
    tokio::task::spawn_blocking(crate::engine::uninstall::detect_updater_capabilities)
        .await
        .map_err(|e| AppError::Io(format!("Failed to inspect updater capabilities: {}", e)))
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    timeout_ms: Option<u64>,
) -> Result<Option<crate::engine::updater::UpdaterReleaseInfo>, AppError> {
    state.updater.check(&app, timeout_ms).await
}

#[tauri::command]
pub async fn updater_download(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    version: String,
) -> Result<crate::engine::updater::UpdaterDownloadResult, AppError> {
    state.updater.download(&app, &version).await
}

#[tauri::command]
pub async fn updater_install(
    state: tauri::State<'_, AppState>,
    restart_after_install: bool,
) -> Result<(), AppError> {
    state.updater.install(restart_after_install).await
}

#[tauri::command]
pub async fn updater_discard_staged(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state.updater.discard_staged(&app).await
}

#[tauri::command]
pub async fn perform_full_uninstall(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    options: Option<PerformUninstallOptions>,
) -> Result<(), AppError> {
    let opts = options.unwrap_or_default();
    let app_handle = app.clone();
    let mut manifest = tokio::task::spawn_blocking(move || {
        crate::engine::uninstall::detect_uninstall_manifest_with_app(Some(&app_handle))
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to inspect uninstall manifest: {}", e)))?;
    if manifest.is_dev_build {
        return Err(AppError::PolicyBlocked(
            "Self-uninstall is disabled during development builds to protect your source workspace."
                .to_string(),
        ));
    }

    if opts.remove_arduino_toolchain {
        state.toolchain.invalidate_installed_cores();
        for p in &manifest.optional_toolchain_paths {
            if !manifest.target_paths.contains(p) {
                manifest.target_paths.push(p.clone());
            }
        }
    }

    #[cfg(unix)]
    if manifest.is_deb_package && !manifest.deb_packages.is_empty() {
        let packages = manifest.deb_packages.clone();
        tokio::task::spawn_blocking(move || {
            crate::engine::uninstall::purge_deb_packages_with_pkexec(&packages)
        })
        .await
        .map_err(|e| AppError::Io(format!("Failed to run package uninstaller: {}", e)))?
        .map_err(AppError::Io)?;
    }

    state.serial.stop(None, None).await;

    let extra_secrets = opts.extra_secret_keys;
    let _ = tokio::task::spawn_blocking(move || {
        crate::engine::secrets::purge_all_app_secrets(&extra_secrets);
    })
    .await;

    let manifest_for_spawn = manifest.clone();
    tokio::task::spawn_blocking(move || {
        crate::engine::uninstall::spawn_detached_uninstall(&manifest_for_spawn)
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to launch uninstaller: {}", e)))?
    .map_err(AppError::Io)?;

    let app_clone = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        for (_, win) in app_clone.webview_windows() {
            let _ = win.close();
        }
        app_clone.exit(0);
    });

    Ok(())
}

pub(crate) fn build_new_window_url(label: &str, sketch_path: Option<&str>) -> String {
    let encoded_label = percent_encode_query_component(label);
    if let Some(path) = sketch_path {
        format!(
            "index.html?window={}&sketch={}",
            encoded_label,
            percent_encode_query_component(path)
        )
    } else {
        format!("index.html?window={}", encoded_label)
    }
}

#[tauri::command]
pub async fn create_new_window(
    app: AppHandle,
    sketch_path: Option<String>,
) -> Result<String, AppError> {
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let label = format!("win_{}", timestamp);

    let url_str = build_new_window_url(&label, sketch_path.as_deref());

    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url_str.into()))
        .title("FlashCode")
        .inner_size(1280.0, 800.0)
        .min_inner_size(960.0, 600.0)
        .resizable(true)
        .maximized(false);

    if let Some(icon) = crate::app_window_icon() {
        builder = builder
            .icon(icon)
            .map_err(|e| AppError::Io(format!("Failed to apply window icon: {}", e)))?;
    }

    let window = builder
        .build()
        .map_err(|e| AppError::Io(format!("Failed to create new window: {}", e)))?;
    let _ = window.show();
    let _ = window.set_focus();

    Ok(label)
}

#[tauri::command]
pub async fn focus_window(app: AppHandle, label: String) -> Result<(), AppError> {
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        Ok(())
    } else {
        Err(AppError::NotFound(format!("Window {} not found", label)))
    }
}

#[tauri::command]
pub async fn lsp_start(
    window_label: String,
    workspace_dir: String,
    compile_commands_dir: Option<String>,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<bool, AppError> {
    let safe_workspace =
        tokio::task::spawn_blocking(move || validate_safe_user_path(&workspace_dir, true))
            .await
            .map_err(|e| AppError::Io(format!("Path validation failed: {}", e)))??;
    let safe_workspace_str = crate::engine::platform_fs::strip_verbatim_prefix(&safe_workspace)
        .to_string_lossy()
        .to_string();
    state
        .lsp
        .start(
            &window_label,
            &safe_workspace_str,
            compile_commands_dir.as_deref(),
            app,
        )
        .await
        .map_err(AppError::Toolchain)
}

#[tauri::command]
pub async fn lsp_send_message(
    window_label: String,
    json_rpc_payload: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .lsp
        .send_message(&window_label, &json_rpc_payload)
        .await
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn lsp_stop(
    window_label: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state.lsp.stop(&window_label).await.map_err(AppError::Io)
}

#[tauri::command]
pub async fn scan_sketch_pins(
    sketch_dir: Option<String>,
    fqbn: String,
    live_files: Option<Vec<crate::engine::pin_scanner::LiveSourceOverlay>>,
) -> Result<crate::engine::pin_scanner::PinScanReport, AppError> {
    tokio::task::spawn_blocking(move || {
        crate::engine::pin_scanner::scan_sketch_pins_with_overlays(
            sketch_dir.as_deref(),
            &fqbn,
            live_files.as_deref().unwrap_or(&[]),
        )
    })
    .await
    .map_err(|e| AppError::Io(format!("Pin scan task failed: {}", e)))?
    .map_err(AppError::InvalidInput)
}

#[tauri::command]
pub async fn discover_ota_devices(
    force_refresh: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::engine::ota::OtaDeviceInfo>, AppError> {
    state
        .ota
        .discover_devices(force_refresh.unwrap_or(false))
        .await
        .map_err(AppError::Network)
}

#[tauri::command]
pub async fn add_manual_ota_device(
    ip: String,
    port: Option<u16>,
    hostname: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<crate::engine::ota::OtaDeviceInfo, AppError> {
    state
        .ota
        .add_manual_device(&ip, port, hostname.as_deref())
        .await
        .map_err(AppError::InvalidInput)
}

#[tauri::command]
pub async fn set_ota_password(device_key: String, password: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        crate::engine::ota::set_ota_password(&device_key, &password)
    })
    .await
    .map_err(|e| AppError::Keychain(format!("Keychain task failed: {}", e)))?
    .map_err(AppError::Keychain)
}

#[tauri::command]
pub async fn get_has_ota_password(device_key: String) -> Result<bool, AppError> {
    tokio::task::spawn_blocking(move || crate::engine::ota::get_has_ota_password(&device_key))
        .await
        .map_err(|e| AppError::Keychain(format!("Keychain task failed: {}", e)))?
        .map_err(AppError::Keychain)
}

#[cfg(test)]
mod tests {
    use super::build_new_window_url;

    #[test]
    fn new_window_url_always_includes_window_label() {
        assert_eq!(
            build_new_window_url("win_1700000000000", None),
            "index.html?window=win_1700000000000"
        );
        assert_eq!(
            build_new_window_url("win_1700000000001", Some("/tmp/my sketch/main.ino")),
            "index.html?window=win_1700000000001&sketch=%2Ftmp%2Fmy%20sketch%2Fmain.ino"
        );
    }
}
