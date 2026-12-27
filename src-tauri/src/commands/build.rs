use crate::engine::error::AppError;
use crate::engine::paths::{is_sketch_source_ext, validate_safe_user_path};
use crate::engine::perf_trace;
use crate::engine::toolchain::bootstrap::{
    check_core_for_upload, CoreProvisionMode, CoreUploadCheck, UPLOAD_STOPPED_PREFIX,
};
use crate::engine::toolchain::{emit_upload_progress, BuildResult, ToolchainEngine};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::AppHandle;

static NEXT_STAGE_TMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SketchFilePayload {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadSketchCommandRequest {
    pub code: Option<String>,
    pub sketch_path: Option<String>,
    pub files: Option<Vec<SketchFilePayload>>,
    pub fqbn: String,
    pub port: String,
    pub upload_speed: Option<String>,
    pub ota_password: Option<String>,
    pub window_label: Option<String>,
    #[serde(default)]
    pub run_id: Option<String>,
}

fn stopped_build_result(stderr: String) -> BuildResult {
    BuildResult {
        success: false,
        elapsed_ms: 0,
        stdout: String::new(),
        stderr,
        ccache_used: false,
        cached_build: false,
    }
}

fn upload_cancelled_err() -> AppError {
    AppError::Toolchain("Upload cancelled by user.".to_string())
}

fn sanitize_staging_filename(raw_name: &str) -> Result<String, AppError> {
    let trimmed = raw_name.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::InvalidInput(
            "Staging filename cannot be empty or contain null bytes".into(),
        ));
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.contains('/') {
        return Err(AppError::InvalidInput(format!(
            "Staging filename '{}' must not contain path separators",
            raw_name
        )));
    }
    if Path::new(&normalized)
        .components()
        .any(|c| matches!(c, Component::ParentDir))
        || normalized.contains("..")
    {
        return Err(AppError::InvalidInput(format!(
            "Staging filename '{}' contains forbidden '..' traversal",
            raw_name
        )));
    }
    if normalized.starts_with('.') {
        return Err(AppError::InvalidInput(format!(
            "Dotfiles ('{}') are not allowed in sketch staging",
            raw_name
        )));
    }
    let ext = Path::new(&normalized)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    if !is_sketch_source_ext(ext) {
        return Err(AppError::InvalidInput(format!(
            "Unsupported sketch staging file extension for '{}'",
            raw_name
        )));
    }
    Ok(normalized)
}

fn write_file_if_changed(dir: &Path, file_name: &str, bytes: &[u8]) -> Result<(), AppError> {
    let target = dir.join(file_name);
    if !target.starts_with(dir) {
        return Err(AppError::PolicyBlocked(format!(
            "Staging path '{}' escapes staging directory",
            file_name
        )));
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.file_type().is_file() && meta.len() == bytes.len() as u64 {
            if let Ok(existing) = std::fs::read(&target) {
                if existing == bytes {
                    return Ok(());
                }
            }
        }
    }
    let tmp = dir.join(format!(
        ".fc-stage-{}-{}.tmp",
        std::process::id(),
        NEXT_STAGE_TMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Io(e.to_string()));
    }
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        AppError::Io(e.to_string())
    })
}

fn prepare_sketch_path(
    code: Option<String>,
    sketch_path: Option<String>,
    files: Option<Vec<SketchFilePayload>>,
    window_label: Option<&str>,
) -> Result<PathBuf, AppError> {
    if let Some(ref c) = code {
        let saved_sketch = sketch_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let safe_id = ToolchainEngine::staging_id_for_sketch(saved_sketch, window_label);
        let main_name = format!("{}.ino", safe_id);
        let mut desired: HashMap<String, &str> = HashMap::new();
        desired.insert(main_name.clone(), c.as_str());

        if let Some(ref extra_files) = files {
            let mut skipped_primary_ino = false;
            for f in extra_files {
                let file_name = sanitize_staging_filename(&f.name)?;
                if file_name == main_name {
                    continue;
                }
                if file_name.ends_with(".ino") && !skipped_primary_ino && f.content == *c {
                    skipped_primary_ino = true;
                    continue;
                }
                desired.insert(file_name, f.content.as_str());
            }
        }

        let s_dir = ToolchainEngine::get_staging_dir(&safe_id);
        std::fs::create_dir_all(&s_dir)?;
        let canonical_s_dir = std::fs::canonicalize(&s_dir)?;

        for (file_name, content) in &desired {
            write_file_if_changed(&canonical_s_dir, file_name, content.as_bytes())?;
        }
        for entry in std::fs::read_dir(&canonical_s_dir)? {
            let entry = entry?;
            let p = entry.path();
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if desired.contains_key(name_str) {
                continue;
            }
            if p.is_file() {
                if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                    if is_sketch_source_ext(ext) {
                        std::fs::remove_file(&p)?;
                    }
                }
            }
        }

        Ok(canonical_s_dir.join(&main_name))
    } else if let Some(ref p) = sketch_path {
        validate_safe_user_path(p, true)
    } else {
        Ok(ToolchainEngine::get_sketch_dir().join("sketch.ino"))
    }
}

async fn prepare_sketch_path_async(
    code: Option<String>,
    sketch_path: Option<String>,
    files: Option<Vec<SketchFilePayload>>,
    window_label: Option<String>,
) -> Result<PathBuf, AppError> {
    tokio::task::spawn_blocking(move || {
        prepare_sketch_path(code, sketch_path, files, window_label.as_deref())
    })
    .await
    .map_err(|e| AppError::Io(format!("Failed to prepare sketch path: {}", e)))?
}

#[tauri::command]
pub async fn compile_sketch(
    code: Option<String>,
    sketch_path: Option<String>,
    files: Option<Vec<SketchFilePayload>>,
    fqbn: String,
    window_label: Option<String>,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<BuildResult, AppError> {
    let ipc_t0 = perf_trace::now();
    perf_trace::event(
        "compile.ipc_enter",
        "compile",
        json!({ "has_code": code.is_some(), "has_sketch_path": sketch_path.is_some() }),
    );
    let cancel = state.toolchain.begin_build_cancel(window_label.as_deref());
    let lock_span = perf_trace::SpanGuard::start("compile.lock_wait", "compile");
    let _build_guard = state.toolchain.build_lock.lock().await;
    lock_span.finish(serde_json::Value::Null);
    let init_span = perf_trace::SpanGuard::start("compile.engine_init", "compile");
    let engine = state.toolchain.engine();
    init_span.finish(serde_json::Value::Null);
    let logical_sketch = sketch_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|p| crate::engine::toolchain::canonical_sketch_root(Path::new(p)));
    let prep_span = perf_trace::SpanGuard::start("compile.prepare_sketch", "compile");
    let path_res = prepare_sketch_path_async(code, sketch_path, files, window_label.clone()).await;
    prep_span.finish(json!({ "ok": path_res.is_ok() }));
    let (res, pending_save) = match path_res {
        Ok(path) => match engine
            .compile_with_cancel_and_layout(
                &path,
                &fqbn,
                Some(&app),
                window_label.as_deref(),
                "compile",
                cancel.clone(),
                logical_sketch.as_deref(),
                Some(Arc::clone(&state.toolchain)),
                CoreProvisionMode::InstallAndWait,
            )
            .await
        {
            Ok((build, _layout, save)) => (Ok(build), save),
            Err(e) => (Err(AppError::Toolchain(e)), None),
        },
        Err(e) => (Err(e), None),
    };
    drop(_build_guard);
    if let Some(save) = pending_save {
        tokio::task::spawn_blocking(save);
    }
    state
        .toolchain
        .clear_build_cancel(window_label.as_deref(), &cancel);
    perf_trace::finish(
        ipc_t0,
        "compile.ipc_exit",
        "compile",
        json!({ "ok": res.is_ok(), "success": res.as_ref().is_ok_and(|r| r.success) }),
    );
    res
}

#[tauri::command]
pub async fn cancel_compile(
    window_label: Option<String>,
    run_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<bool, AppError> {
    Ok(state
        .toolchain
        .cancel_build_for_run(window_label.as_deref(), run_id.as_deref()))
}

#[tauri::command]
pub async fn upload_sketch(
    request: UploadSketchCommandRequest,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<BuildResult, AppError> {
    let ipc_t0 = perf_trace::now();
    let UploadSketchCommandRequest {
        code,
        sketch_path,
        files,
        fqbn,
        port,
        upload_speed,
        ota_password,
        window_label,
        run_id,
    } = request;
    let engine = state.toolchain.engine();
    let serial = &state.serial;
    let win_ref = window_label.as_deref();
    let is_ota = crate::engine::ota::is_ota_port(&port);
    if let Err(err_msg) = crate::engine::ota::validate_ota_partition_scheme(&port, &fqbn) {
        emit_upload_progress(Some(&app), win_ref, "upload", "error", &err_msg);
        return Ok(stopped_build_result(err_msg));
    }
    let cancel = state
        .toolchain
        .begin_build_cancel_for_run(win_ref, run_id.as_deref());
    if cancel.is_cancelled() {
        state.toolchain.clear_build_cancel(win_ref, &cancel);
        return Err(upload_cancelled_err());
    }
    // Check board core readiness before acquiring build_lock or staging files so uploads
    // never block for a multi-hundred-MB download.
    match check_core_for_upload(Arc::clone(&state.toolchain), &fqbn, Some(&app), &cancel).await {
        CoreUploadCheck::Ready => {}
        CoreUploadCheck::Stopped { message, is_error } => {
            emit_upload_progress(
                Some(&app),
                win_ref,
                "core",
                if is_error { "error" } else { "warning" },
                &message,
            );
            state.toolchain.clear_build_cancel(win_ref, &cancel);
            return Ok(stopped_build_result(message));
        }
        CoreUploadCheck::Cancelled => {
            state.toolchain.clear_build_cancel(win_ref, &cancel);
            return Err(upload_cancelled_err());
        }
    }

    let _build_guard = state.toolchain.build_lock.lock().await;
    if cancel.is_cancelled() {
        state.toolchain.clear_build_cancel(win_ref, &cancel);
        return Err(upload_cancelled_err());
    }

    let logical_sketch = sketch_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|p| crate::engine::toolchain::canonical_sketch_root(Path::new(p)));
    let path = match prepare_sketch_path_async(code, sketch_path, files, window_label.clone()).await
    {
        Ok(p) => p,
        Err(e) => {
            state.toolchain.clear_build_cancel(win_ref, &cancel);
            return Err(e);
        }
    };
    if cancel.is_cancelled() {
        state.toolchain.clear_build_cancel(win_ref, &cancel);
        return Err(upload_cancelled_err());
    }

    emit_upload_progress(
        Some(&app),
        win_ref,
        "compile",
        "info",
        &format!("[Compiler] Compiling firmware for {}...", fqbn),
    );

    let (compile_res, prepared_layout, pending_save) = match engine
        .compile_with_cancel_and_layout(
            &path,
            &fqbn,
            Some(&app),
            win_ref,
            "compile",
            cancel.clone(),
            logical_sketch.as_deref(),
            Some(Arc::clone(&state.toolchain)),
            CoreProvisionMode::EnqueueBackgroundAndStop,
        )
        .await
    {
        Ok(r) => r,
        Err(e) => {
            state.toolchain.clear_build_cancel(win_ref, &cancel);
            if e.starts_with(UPLOAD_STOPPED_PREFIX) {
                emit_upload_progress(Some(&app), win_ref, "core", "warning", &e);
                return Ok(stopped_build_result(e));
            }
            return Err(AppError::Toolchain(e));
        }
    };
    if let Some(save) = pending_save {
        tokio::task::spawn_blocking(save);
    }

    if cancel.is_cancelled() {
        state.toolchain.clear_build_cancel(win_ref, &cancel);
        return Err(upload_cancelled_err());
    }

    if !compile_res.success {
        emit_upload_progress(
            Some(&app),
            win_ref,
            "compile",
            "error",
            "[Upload Aborted] Compilation failed. Fix compiler errors before uploading.",
        );
        state.toolchain.clear_build_cancel(win_ref, &cancel);
        return Ok(compile_res);
    }

    emit_upload_progress(
        Some(&app),
        win_ref,
        "compile",
        "info",
        &format!(
            "[Compiler] Build ready in {}ms. {}...",
            compile_res.elapsed_ms,
            if is_ota {
                format!("Starting wireless OTA upload to {}", port)
            } else {
                format!("Handing off port {} for flashing", port)
            }
        ),
    );

    if !is_ota {
        serial.pause_for_upload(&port, &app).await;
    }

    let upload_outcome = engine
        .upload_with_cancel_and_layout(
            crate::engine::toolchain::runner::UploadRequest {
                sketch_path: &path,
                fqbn: &fqbn,
                port: &port,
                upload_speed: upload_speed.as_deref(),
                ota_password: ota_password.as_deref(),
                app: Some(&app),
                window_label: win_ref,
            },
            cancel.clone(),
            Some(&prepared_layout),
            logical_sketch.as_deref(),
        )
        .await;
    state.toolchain.clear_build_cancel(win_ref, &cancel);

    if !is_ota {
        if let Err(resume_err) = serial.resume_after_upload(&port, &app).await {
            emit_upload_progress(
                Some(&app),
                win_ref,
                "resume",
                "warning",
                &format!("[Serial Monitor Warning] {}", resume_err),
            );
        }
    }

    let outcome = match upload_outcome {
        Ok(res) => {
            if res.success {
                emit_upload_progress(
                    Some(&app),
                    win_ref,
                    "upload",
                    "info",
                    &format!(
                        "[Success] Firmware uploaded to {} in {}ms!",
                        port, res.elapsed_ms
                    ),
                );
            } else {
                emit_upload_progress(
                    Some(&app),
                    win_ref,
                    "upload",
                    "error",
                    "[Upload Failed] Flashing tool exited with an error.",
                );
            }
            Ok(res)
        }
        Err(e) => Err(AppError::Toolchain(e)),
    };
    perf_trace::finish(
        ipc_t0,
        "upload.ipc_exit",
        "upload",
        json!({ "ok": outcome.is_ok(), "success": outcome.as_ref().is_ok_and(|r| r.success) }),
    );
    outcome
}

#[tauri::command]
pub async fn generate_compile_commands(
    sketch_dir: String,
    fqbn: String,
    state: tauri::State<'_, AppState>,
) -> Result<String, AppError> {
    let safe_dir = tokio::task::spawn_blocking(move || validate_safe_user_path(&sketch_dir, true))
        .await
        .map_err(|e| AppError::Io(format!("Path validation failed: {}", e)))??;
    state
        .toolchain
        .engine()
        .generate_compile_commands_for_state(&state.toolchain, &safe_dir, &fqbn)
        .await
        .map_err(AppError::Toolchain)
}

#[tauri::command]
pub async fn decode_backtrace(
    fqbn: Option<String>,
    elf_path: Option<String>,
    addresses: Vec<String>,
    window_label: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::engine::backtrace::DecodedFrame>, AppError> {
    let win_key = window_label.as_deref().unwrap_or("main");
    let cached = state.toolchain.get_last_build_artifact(win_key);

    let resolved_elf = elf_path
        .filter(|s| !s.trim().is_empty())
        .or_else(|| cached.as_ref().map(|a| a.elf_path.clone()))
        .ok_or_else(|| {
            AppError::NotFound(
                "No compiled .elf binary available in this session. Compile (Verify) the sketch first to decode backtraces."
                    .to_string(),
            )
        })?;

    let resolved_fqbn = fqbn
        .filter(|s| !s.trim().is_empty())
        .or_else(|| cached.as_ref().map(|a| a.fqbn.clone()))
        .unwrap_or_else(|| "esp32:esp32:esp32".to_string());

    crate::engine::backtrace::decode_backtrace_addresses(resolved_fqbn, resolved_elf, addresses)
        .await
        .map_err(AppError::Toolchain)
}

#[tauri::command]
pub fn get_last_build_artifact(
    window_label: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Option<crate::engine::toolchain::LastBuildArtifact> {
    state
        .toolchain
        .get_last_build_artifact(window_label.as_deref().unwrap_or("main"))
}

#[tauri::command]
pub fn get_firmware_memory_report(
    window_label: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Option<crate::engine::memory_analyzer::MemoryReport> {
    state
        .toolchain
        .get_last_memory_report(window_label.as_deref().unwrap_or("main"))
}

#[cfg(test)]
#[path = "build_tests.rs"]
mod tests;
