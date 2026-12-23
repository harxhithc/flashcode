use crate::engine::dependencies::{DependencyEngine, MissingLibrary};
use crate::engine::error::AppError;
use crate::engine::library_manager::{
    self, ArduinoLibrary, LibraryMutationResult, LibrarySearchResult,
};
use crate::state::AppState;

#[tauri::command]
pub async fn scan_missing_libraries(
    code: String,
    local_files: Option<Vec<String>>,
    extra_codes: Option<Vec<String>>,
    sketch_dir: Option<String>,
) -> Result<Vec<MissingLibrary>, AppError> {
    let locals = local_files.unwrap_or_default();
    let mut codes = Vec::with_capacity(1 + extra_codes.as_ref().map_or(0, Vec::len));
    if !code.is_empty() {
        codes.push(code);
    }
    if let Some(extras) = extra_codes {
        for c in extras {
            if !c.is_empty() {
                codes.push(c);
            }
        }
    }
    tokio::task::spawn_blocking(move || {
        DependencyEngine::scan_missing_sketch(&codes, &locals, sketch_dir.as_deref())
    })
    .await
    .map_err(|e| AppError::Toolchain(format!("Failed to scan missing libraries: {}", e)))
}

#[tauri::command]
pub async fn get_installed_libraries_detailed(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ArduinoLibrary>, AppError> {
    Ok(library_manager::get_installed_libraries(&state.libraries).await)
}

#[tauri::command]
pub async fn search_libraries(
    query: String,
    category: String,
    installed_only: bool,
    force_refresh: Option<bool>,
    offset: Option<usize>,
    limit: Option<usize>,
    state: tauri::State<'_, AppState>,
) -> Result<LibrarySearchResult, AppError> {
    Ok(library_manager::search_libraries(
        &state.libraries,
        query,
        category,
        installed_only,
        force_refresh.unwrap_or(false),
        offset.unwrap_or(0),
        limit.unwrap_or(10),
    )
    .await)
}

#[tauri::command]
pub async fn install_library(
    library_name: String,
    version: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMutationResult, AppError> {
    Ok(library_manager::install_library_tracked(
        &state.libraries,
        library_name,
        version,
        Some(&app),
    )
    .await)
}

#[tauri::command]
pub async fn uninstall_library(
    library_name: String,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMutationResult, AppError> {
    Ok(library_manager::uninstall_library(&state.libraries, library_name).await)
}

#[tauri::command]
pub async fn install_library_zip(
    zip_path: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMutationResult, AppError> {
    Ok(library_manager::install_library_zip_tracked(&state.libraries, zip_path, Some(&app)).await)
}

#[tauri::command]
pub async fn install_library_git(
    git_url: String,
    version: Option<String>,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMutationResult, AppError> {
    Ok(
        library_manager::install_library_git_tracked(
            &state.libraries,
            git_url,
            version,
            Some(&app),
        )
        .await,
    )
}
