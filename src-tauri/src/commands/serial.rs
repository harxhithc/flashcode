use crate::engine::error::AppError;
use crate::engine::serial::{SerialDetector, SerialPortInfo};
use crate::state::AppState;
use tauri::AppHandle;

#[tauri::command]
pub async fn detect_serial_ports() -> Result<Vec<SerialPortInfo>, AppError> {
    tokio::task::spawn_blocking(SerialDetector::list_ports)
        .await
        .map_err(|e| AppError::Io(format!("Failed to list serial ports: {}", e)))
}

#[tauri::command]
pub async fn start_serial_monitor(
    port: String,
    baud_rate: u32,
    window_label: Option<String>,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    if crate::engine::ota::is_ota_port(&port) {
        return Err(AppError::InvalidInput(
            "Wireless OTA targets do not use USB Serial Monitor.".to_string(),
        ));
    }
    state.serial.start(port, baud_rate, window_label, app).await
}

#[tauri::command]
pub async fn stop_serial_monitor(
    port: Option<String>,
    window_label: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .stop(port.as_deref(), window_label.as_deref())
        .await;
    Ok(())
}

#[tauri::command]
pub async fn send_serial_data(
    data: String,
    port: Option<String>,
    window_label: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .write(&data, port.as_deref(), window_label.as_deref())
        .await
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn reset_target_board(
    port: Option<String>,
    window_label: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .reset_board(port.as_deref(), window_label.as_deref())
        .await
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn set_serial_dtr(
    port_name: String,
    level: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .set_dtr(&port_name, level)
        .await
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn set_serial_rts(
    port_name: String,
    level: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .set_rts(&port_name, level)
        .await
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn pulse_board_reset(
    port_name: String,
    method: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .pulse_board_reset(&port_name, method)
        .await
        .map_err(AppError::Io)
}

#[tauri::command]
pub async fn get_port_lock_statuses(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::engine::serial::PortLockStatus>, AppError> {
    Ok(state.serial.get_locked_ports().await)
}

#[tauri::command]
pub async fn transfer_port_lock(
    port: String,
    window_label: String,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    state
        .serial
        .transfer_port_lock(&port, &window_label, &app)
        .await
        .map_err(AppError::PortLocked)
}
