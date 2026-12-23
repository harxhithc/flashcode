use crate::commands::map_policy_or_err;
use crate::engine::error::AppError;
use crate::engine::toolchain::{BoardConfigOption, BoardInfo, ToolchainEngine};
use crate::state::AppState;
use std::sync::Arc;
use tauri::AppHandle;

#[tauri::command]
pub async fn get_default_boards(app: AppHandle) -> Vec<BoardInfo> {
    use tauri::Manager;
    let toolchain = Arc::clone(&app.state::<AppState>().toolchain);
    ToolchainEngine::get_default_boards_nonblocking(toolchain, Some(app)).await
}

#[tauri::command]
pub async fn get_board_options(fqbn: String) -> Vec<BoardConfigOption> {
    ToolchainEngine::get_board_options(&fqbn).await
}

#[tauri::command]
pub async fn list_board_cores(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::engine::toolchain::BoardCoreInfo>, AppError> {
    crate::engine::toolchain::list_board_cores(&state.toolchain)
        .await
        .map_err(AppError::Toolchain)
}

#[tauri::command]
pub async fn install_or_update_core(
    platform_id: String,
    version: Option<String>,
    sketch_dir: Option<String>,
    fqbn: Option<String>,
    allow_upgrade: Option<bool>,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    crate::engine::toolchain::install_or_update_core(
        Arc::clone(&state.toolchain),
        platform_id,
        version,
        Some(&app),
        sketch_dir,
        fqbn,
        allow_upgrade.unwrap_or(false),
        &crate::engine::process::ProcessCancel::none(),
    )
    .await
    .map_err(|e| map_policy_or_err(e, AppError::Toolchain))
}

#[tauri::command]
pub async fn cancel_core_install(state: tauri::State<'_, AppState>) -> Result<(), AppError> {
    state.toolchain.cancel_core_install();
    crate::engine::toolchain::install_queue::clear_jobs_on_user_cancel(&state.toolchain).await;
    Ok(())
}

#[tauri::command]
pub async fn manage_additional_board_urls(
    action: String,
    url: Option<String>,
) -> Result<Vec<String>, AppError> {
    crate::engine::toolchain::manage_additional_board_urls(action, url)
        .await
        .map_err(|e| map_policy_or_err(e, AppError::Toolchain))
}

#[tauri::command]
pub async fn get_toolchain_status(
    state: tauri::State<'_, AppState>,
) -> Result<crate::engine::toolchain::bootstrap::ToolchainStatus, AppError> {
    Ok(crate::engine::toolchain::bootstrap::get_toolchain_status(&state.toolchain).await)
}

#[tauri::command]
pub async fn provision_starter_core(
    platform_id: Option<String>,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let target = platform_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "arduino:avr".to_string());
    crate::engine::toolchain::cores::install_or_update_core(
        Arc::clone(&state.toolchain),
        target,
        None,
        Some(&app),
        None,
        None,
        false,
        &crate::engine::process::ProcessCancel::none(),
    )
    .await
    .map_err(|e| map_policy_or_err(e, AppError::Toolchain))
}

#[tauri::command]
pub async fn list_downloads(
    state: tauri::State<'_, AppState>,
) -> Result<crate::engine::downloads::DownloadsSnapshot, AppError> {
    crate::engine::downloads::list_downloads(&state.toolchain, &state.libraries).await
}

#[tauri::command]
pub async fn pause_download(
    id: String,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    crate::engine::downloads::pause_download(&id, &state.toolchain, &state.libraries, Some(&app))
        .await
}

#[tauri::command]
pub async fn resume_download(
    id: String,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    crate::engine::downloads::resume_download(&id, &state.toolchain, &state.libraries, Some(app))
        .await
}

#[tauri::command]
pub async fn delete_download(
    id: String,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    crate::engine::downloads::delete_download(&id, &state.toolchain, &state.libraries, Some(&app))
        .await
}
