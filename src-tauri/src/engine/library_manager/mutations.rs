use super::catalog::{fetch_cli_search_entries, has_library_index};
use super::{
    ActiveLibraryDownload, LibraryCatalogState, LibraryDownloadRecord, LibraryMutationResult,
};
use crate::engine::dependencies::{normalize_token, strip_header_ext, DependencyEngine};
use crate::engine::http::load_policy_async;
use crate::engine::platform::resolve_arduino_cli;
use crate::engine::policy::{enforce_online_allowed, validate_git_or_network_url};
use crate::engine::process::{
    run_captured, run_streaming, ProcessCancel, ProcessSpec, StreamSource,
};
use crate::engine::toolchain::cores::{parse_cli_percentage, strip_ansi_simple};
use crate::engine::toolchain::install_queue::emit_downloads_updated;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::sync::Notify;

type LibCancelHandle = (Arc<AtomicBool>, Arc<Notify>, Arc<AtomicBool>);

fn err_result(target: Option<String>, msg: impl Into<String>) -> LibraryMutationResult {
    LibraryMutationResult {
        success: false,
        target,
        stdout: None,
        stderr: Some(msg.into()),
    }
}

fn begin_library_download(
    state: &LibraryCatalogState,
    key: &str,
    version: Option<&str>,
    source: &str,
    app: Option<&AppHandle>,
) -> LibCancelHandle {
    let handle = (
        Arc::new(AtomicBool::new(false)),
        Arc::new(Notify::new()),
        Arc::new(AtomicBool::new(false)),
    );
    {
        let mut guard = state.downloads.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(
            key.to_string(),
            ActiveLibraryDownload {
                record: LibraryDownloadRecord {
                    target: key.to_string(),
                    version: version.map(ToString::to_string),
                    source: source.to_string(),
                    status: "downloading".to_string(),
                    progress_pct: 0,
                    message: format!("Installing {}...", key),
                    error: None,
                },
                cancel: Some((
                    Arc::clone(&handle.0),
                    Arc::clone(&handle.1),
                    Arc::clone(&handle.2),
                )),
            },
        );
    }
    state.persist_downloads();
    emit_downloads_updated(app);
    handle
}

fn finish_library_download(
    state: &LibraryCatalogState,
    key: &str,
    handle: &LibCancelHandle,
    result: &LibraryMutationResult,
    app: Option<&AppHandle>,
) {
    let paused = handle.2.load(Ordering::SeqCst);
    {
        let mut guard = state.downloads.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(key) else {
            return;
        };
        let still_same = entry
            .cancel
            .as_ref()
            .is_some_and(|(f, _, _)| Arc::ptr_eq(f, &handle.0));
        if !still_same {
            return;
        }
        entry.cancel = None;
        if paused {
            entry.record.status = "paused".to_string();
            entry.record.message = "Paused.".to_string();
            entry.record.error = None;
        } else if result.success {
            guard.remove(key);
        } else {
            entry.record.status = "failed".to_string();
            entry.record.message = "Failed.".to_string();
            entry.record.error = result.stderr.clone();
        }
    }
    state.persist_downloads();
    emit_downloads_updated(app);
}

pub fn pause_library_download(
    state: &LibraryCatalogState,
    target: &str,
    app: Option<&AppHandle>,
) -> bool {
    let key = target.trim();
    let found = {
        let mut guard = state.downloads.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(key) else {
            return false;
        };
        entry.record.status = "paused".to_string();
        entry.record.message = "Paused.".to_string();
        entry.record.error = None;
        if let Some((flag, notify, paused)) = &entry.cancel {
            paused.store(true, Ordering::SeqCst);
            flag.store(true, Ordering::SeqCst);
            notify.notify_waiters();
        }
        true
    };
    if found {
        state.persist_downloads();
        emit_downloads_updated(app);
    }
    found
}

pub fn delete_library_download(
    state: &LibraryCatalogState,
    target: &str,
    app: Option<&AppHandle>,
) -> Option<LibraryDownloadRecord> {
    let key = target.trim();
    let removed = {
        let mut guard = state.downloads.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard.remove(key)?;
        if let Some((flag, notify, paused)) = entry.cancel {
            paused.store(false, Ordering::SeqCst);
            flag.store(true, Ordering::SeqCst);
            notify.notify_waiters();
        }
        entry.record
    };
    state.persist_downloads();
    emit_downloads_updated(app);
    Some(removed)
}

pub(super) async fn update_library_index() {
    let cli = resolve_arduino_cli();
    let _ = run_captured(
        ProcessSpec::arduino_cli(&cli)
            .args(["lib", "update-index"])
            .timeout(Duration::from_secs(45)),
    )
    .await;
}

async fn run_lib_mutation_streaming(
    state: &LibraryCatalogState,
    key: &str,
    args: Vec<String>,
    unsafe_install: bool,
    target: String,
    handle: &LibCancelHandle,
    app: Option<&AppHandle>,
) -> LibraryMutationResult {
    let cli = resolve_arduino_cli();
    let mut spec = ProcessSpec::arduino_cli(&cli)
        .args(&args)
        .timeout(Duration::from_secs(600));
    if unsafe_install {
        spec = spec.env("ARDUINO_LIBRARY_ENABLE_UNSAFE_INSTALL", "true");
    }

    let cancel = ProcessCancel::from_flag(Arc::clone(&handle.0)).with_notify(Arc::clone(&handle.1));
    let mut last_emit = Instant::now() - Duration::from_secs(2);
    let mut pct = 5u8;

    let result = match run_streaming(spec, cancel, |source, line| {
        if source != StreamSource::Stdout {
            return;
        }
        let clean = strip_ansi_simple(line).trim().to_string();
        if clean.is_empty() || last_emit.elapsed() < Duration::from_millis(800) {
            return;
        }
        if let Some(parsed) = parse_cli_percentage(&clean) {
            pct = parsed;
        } else {
            pct = (pct + 2).min(92);
        }
        if let Ok(mut guard) = state.downloads.try_lock() {
            if let Some(entry) = guard.get_mut(key) {
                entry.record.progress_pct = pct;
                entry.record.message = clean;
            }
        }
        emit_downloads_updated(app);
        last_emit = Instant::now();
    })
    .await
    {
        Ok(out) => LibraryMutationResult {
            success: out.success,
            target: Some(target),
            stdout: opt_trimmed(&out.stdout),
            stderr: opt_trimmed(&out.stderr),
        },
        Err(e) => {
            if handle.2.load(Ordering::SeqCst) {
                err_result(Some(target), "Download paused.")
            } else {
                err_result(Some(target), format!("Failed to invoke arduino-cli: {}", e))
            }
        }
    };

    if result.success {
        state.invalidate_installed_cache().await;
    }
    result
}

async fn run_lib_mutation(
    state: &LibraryCatalogState,
    args: Vec<String>,
    unsafe_install: bool,
    target: String,
) -> LibraryMutationResult {
    let cli = resolve_arduino_cli();
    let mut spec = ProcessSpec::arduino_cli(&cli)
        .args(&args)
        .timeout(Duration::from_secs(120));
    if unsafe_install {
        spec = spec.env("ARDUINO_LIBRARY_ENABLE_UNSAFE_INSTALL", "true");
    }

    let result = match run_captured(spec).await {
        Ok(out) => LibraryMutationResult {
            success: out.success,
            target: Some(target),
            stdout: opt_trimmed(&out.stdout),
            stderr: opt_trimmed(&out.stderr),
        },
        Err(e) => err_result(Some(target), format!("Failed to invoke arduino-cli: {}", e)),
    };

    if result.success {
        state.invalidate_installed_cache().await;
    }
    result
}

fn opt_trimmed(raw: &str) -> Option<String> {
    let s = raw.trim().to_string();
    (!s.is_empty()).then_some(s)
}

fn has_unsafe_library_chars(input: &str) -> bool {
    input
        .chars()
        .any(|c| c.is_control() || matches!(c, ';' | '|' | '&' | '$' | '`' | '<' | '>'))
}

fn format_lib_spec(name: &str, version: Option<&str>) -> String {
    match version.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => format!("{}@{}", name, v),
        None => name.to_string(),
    }
}

fn is_library_not_found_err(res: &LibraryMutationResult) -> bool {
    res.stderr
        .as_deref()
        .map(|s| s.to_ascii_lowercase().contains("not found"))
        .unwrap_or(false)
}

async fn search_best_fallback_candidate(raw_input: &str) -> Option<String> {
    let cleaned = strip_header_ext(raw_input.trim());
    if cleaned.is_empty() {
        return None;
    }
    let target_tok = normalize_token(cleaned);
    let raw_lower = raw_input.trim().to_ascii_lowercase();
    let entries = fetch_cli_search_entries(Some(cleaned)).await;
    if entries.is_empty() {
        return None;
    }

    if let Some(exact) = entries.iter().find(|e| {
        e.name_lower == raw_lower || (!target_tok.is_empty() && e.token_lower == target_tok)
    }) {
        return Some(exact.item.name.clone());
    }

    if let Some(by_inc) = entries.iter().find(|e| {
        e.provides_includes_lower
            .iter()
            .any(|inc| inc == &raw_lower || inc.ends_with(&format!("/{}", raw_lower)))
    }) {
        return Some(by_inc.item.name.clone());
    }

    None
}

pub async fn install_library(
    state: &LibraryCatalogState,
    library_name: String,
    version: Option<String>,
) -> LibraryMutationResult {
    install_library_tracked(state, library_name, version, None).await
}

pub async fn install_library_tracked(
    state: &LibraryCatalogState,
    library_name: String,
    version: Option<String>,
    app: Option<&AppHandle>,
) -> LibraryMutationResult {
    let clean_name = library_name.trim();
    if clean_name.is_empty() {
        return err_result(None, "Library name cannot be empty");
    }
    if has_unsafe_library_chars(clean_name)
        || version.as_deref().is_some_and(has_unsafe_library_chars)
    {
        return err_result(
            Some(clean_name.into()),
            "Invalid characters in library name or version",
        );
    }
    let policy = load_policy_async().await;
    if let Err(err) = enforce_online_allowed(&policy, "library installation") {
        return err_result(Some(clean_name.into()), err.to_string());
    }

    let clean_ver = version.as_deref().map(str::trim).filter(|v| !v.is_empty());
    let handle = begin_library_download(state, clean_name, clean_ver, "registry", app);

    let had_index = tokio::task::spawn_blocking(has_library_index)
        .await
        .unwrap_or(false);
    let mut refreshed_index = false;
    if !had_index && !handle.0.load(Ordering::SeqCst) {
        update_library_index().await;
        refreshed_index = true;
    }

    if handle.0.load(Ordering::SeqCst) {
        let res = err_result(Some(clean_name.into()), "Download paused.");
        finish_library_download(state, clean_name, &handle, &res, app);
        return res;
    }

    let resolved_name = DependencyEngine::resolve_library_name_for_install(clean_name)
        .unwrap_or_else(|| clean_name.to_string());
    let spec = format_lib_spec(&resolved_name, clean_ver);
    let mut result = run_lib_mutation_streaming(
        state,
        clean_name,
        vec!["lib".into(), "install".into(), spec.clone()],
        false,
        spec,
        &handle,
        app,
    )
    .await;

    if !handle.0.load(Ordering::SeqCst) && !result.success && is_library_not_found_err(&result) {
        if !refreshed_index {
            update_library_index().await;
            if let Some(re_resolved) =
                DependencyEngine::resolve_library_name_for_install(clean_name)
            {
                if !handle.0.load(Ordering::SeqCst)
                    && !re_resolved.eq_ignore_ascii_case(&resolved_name)
                {
                    let retry_spec = format_lib_spec(&re_resolved, clean_ver);
                    result = run_lib_mutation_streaming(
                        state,
                        clean_name,
                        vec!["lib".into(), "install".into(), retry_spec.clone()],
                        false,
                        retry_spec,
                        &handle,
                        app,
                    )
                    .await;
                }
            }
        }

        if !handle.0.load(Ordering::SeqCst) && !result.success {
            if let Some(fallback_name) = search_best_fallback_candidate(clean_name).await {
                if !fallback_name.eq_ignore_ascii_case(&resolved_name) {
                    let fallback_spec = format_lib_spec(&fallback_name, clean_ver);
                    result = run_lib_mutation_streaming(
                        state,
                        clean_name,
                        vec!["lib".into(), "install".into(), fallback_spec.clone()],
                        false,
                        fallback_spec,
                        &handle,
                        app,
                    )
                    .await;
                }
            }
        }
    }

    finish_library_download(state, clean_name, &handle, &result, app);
    result
}

pub async fn uninstall_library(
    state: &LibraryCatalogState,
    library_name: String,
) -> LibraryMutationResult {
    let clean_name = library_name.trim();
    if clean_name.is_empty() {
        return err_result(None, "Library name cannot be empty");
    }
    run_lib_mutation(
        state,
        vec!["lib".into(), "uninstall".into(), clean_name.into()],
        false,
        clean_name.into(),
    )
    .await
}

pub async fn install_library_zip(
    state: &LibraryCatalogState,
    zip_path: String,
) -> LibraryMutationResult {
    install_library_zip_tracked(state, zip_path, None).await
}

pub async fn install_library_zip_tracked(
    state: &LibraryCatalogState,
    zip_path: String,
    app: Option<&AppHandle>,
) -> LibraryMutationResult {
    let trimmed = zip_path.trim();
    if trimmed.is_empty() || !PathBuf::from(trimmed).is_file() {
        return err_result(
            Some(trimmed.into()),
            format!("ZIP file not found: {}", trimmed),
        );
    }
    let handle = begin_library_download(state, trimmed, None, "zip", app);
    let result = run_lib_mutation_streaming(
        state,
        trimmed,
        vec![
            "lib".into(),
            "install".into(),
            "--zip-path".into(),
            trimmed.into(),
        ],
        true,
        trimmed.into(),
        &handle,
        app,
    )
    .await;
    finish_library_download(state, trimmed, &handle, &result, app);
    result
}

pub async fn install_library_git(
    state: &LibraryCatalogState,
    git_url: String,
    version: Option<String>,
) -> LibraryMutationResult {
    install_library_git_tracked(state, git_url, version, None).await
}

pub async fn install_library_git_tracked(
    state: &LibraryCatalogState,
    git_url: String,
    version: Option<String>,
    app: Option<&AppHandle>,
) -> LibraryMutationResult {
    let trimmed = git_url.trim();
    if trimmed.is_empty() {
        return err_result(None, "Git URL cannot be empty");
    }
    let policy = load_policy_async().await;
    if let Err(err) = validate_git_or_network_url(trimmed, &policy, "git library installation") {
        return err_result(Some(trimmed.into()), err.to_string());
    }
    let clean_ver = version.as_deref().map(str::trim).filter(|v| !v.is_empty());
    let spec = match clean_ver {
        Some(v) => format!("{}#{}", trimmed, v),
        None => trimmed.to_string(),
    };
    let handle = begin_library_download(state, trimmed, clean_ver, "git", app);
    let result = run_lib_mutation_streaming(
        state,
        trimmed,
        vec![
            "lib".into(),
            "install".into(),
            "--git-url".into(),
            spec.clone(),
        ],
        true,
        spec,
        &handle,
        app,
    )
    .await;
    finish_library_download(state, trimmed, &handle, &result, app);
    result
}
