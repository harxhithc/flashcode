use super::board_urls::manage_additional_board_urls;
use super::parse::{parse_cli_percentage, strip_ansi_simple};
use super::types::{core_size_hint, emit_core_progress};
use crate::engine::http::load_policy_async;
use crate::engine::platform::resolve_arduino_data_dirs;
use crate::engine::process::{run_streaming, ProcessCancel, ProcessSpec, StreamSource};
use crate::engine::toolchain::state::ToolchainRuntimeState;
use crate::engine::toolchain::{bootstrap, install_queue, ESP32_INDEX_URL, ESP8266_INDEX_URL};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::AppHandle;
use tokio::sync::{watch, Notify};

const CORE_INSTALL_MAX_DURATION: Duration = Duration::from_secs(7200);
const CORE_INSTALL_IDLE_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_SNAPSHOT_ENTRIES_PER_ROOT: usize = 10_000;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct DiskActivitySnapshot {
    entries: u64,
    total_bytes: u64,
    max_mtime_nanos: u128,
}

struct AbortOnDrop(tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn snapshot_install_disk_activity(roots: &[(PathBuf, bool)]) -> DiskActivitySnapshot {
    let mut snap = DiskActivitySnapshot::default();
    for (root, recursive) in roots {
        if !root.exists() {
            continue;
        }
        let mut queue = VecDeque::new();
        queue.push_back((root.clone(), *recursive));
        let mut seen = 0usize;
        while let Some((dir, recurse)) = queue.pop_front() {
            let Ok(read_dir) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in read_dir.flatten() {
                if seen >= MAX_SNAPSHOT_ENTRIES_PER_ROOT {
                    break;
                }
                seen += 1;
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    snap.entries = snap.entries.saturating_add(1);
                    if ft.is_file() {
                        snap.total_bytes = snap.total_bytes.saturating_add(meta.len());
                    }
                    if let Ok(mtime) = meta.modified().and_then(|t| {
                        t.duration_since(UNIX_EPOCH)
                            .map_err(|_| std::io::Error::other("pre-epoch mtime"))
                    }) {
                        snap.max_mtime_nanos = snap.max_mtime_nanos.max(mtime.as_nanos());
                    }
                }
                if recurse && ft.is_dir() {
                    queue.push_back((entry.path(), true));
                }
            }
        }
    }
    snap
}

#[allow(clippy::too_many_arguments)]
fn spawn_stall_watchdog(
    cancel_flag: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
    mut shutdown_rx: watch::Receiver<bool>,
    run_flag: Arc<AtomicBool>,
    run_notify: Arc<Notify>,
    stall_timed_out: Arc<AtomicBool>,
    last_activity_ms: Arc<AtomicU64>,
    start: Instant,
    idle_timeout: Duration,
    watch_roots: Vec<(PathBuf, bool)>,
) -> AbortOnDrop {
    let now_ms = |start: Instant| start.elapsed().as_millis().min(u64::MAX as u128) as u64;
    let handle = tokio::spawn(async move {
        let mut prev_disk = tokio::task::spawn_blocking({
            let roots = watch_roots.clone();
            move || snapshot_install_disk_activity(&roots)
        })
        .await
        .unwrap_or_default();
        let idle_ms = idle_timeout.as_millis().min(u64::MAX as u128) as u64;
        loop {
            let notified = cancel_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if cancel_flag.load(Ordering::SeqCst) || *shutdown_rx.borrow() {
                run_flag.store(true, Ordering::SeqCst);
                run_notify.notify_waiters();
                return;
            }
            let wait_ms = idle_ms
                .saturating_sub(
                    now_ms(start).saturating_sub(last_activity_ms.load(Ordering::Relaxed)),
                )
                .max(20);
            tokio::select! {
                biased;
                _ = &mut notified => if cancel_flag.load(Ordering::SeqCst) {
                    run_flag.store(true, Ordering::SeqCst);
                    run_notify.notify_waiters();
                    return;
                },
                _ = shutdown_rx.changed() => if *shutdown_rx.borrow() {
                    run_flag.store(true, Ordering::SeqCst);
                    run_notify.notify_waiters();
                    return;
                },
                _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                    if cancel_flag.load(Ordering::SeqCst) || *shutdown_rx.borrow() {
                        run_flag.store(true, Ordering::SeqCst);
                        run_notify.notify_waiters();
                        return;
                    }
                    let elapsed = now_ms(start);
                    if elapsed.saturating_sub(last_activity_ms.load(Ordering::Relaxed)) < idle_ms {
                        continue;
                    }
                    let cur_disk = tokio::task::spawn_blocking({
                        let roots = watch_roots.clone();
                        move || snapshot_install_disk_activity(&roots)
                    })
                    .await
                    .unwrap_or_else(|_| prev_disk.clone());
                    if cur_disk != prev_disk {
                        prev_disk = cur_disk;
                        last_activity_ms.store(elapsed, Ordering::Relaxed);
                        continue;
                    }
                    stall_timed_out.store(true, Ordering::SeqCst);
                    run_flag.store(true, Ordering::SeqCst);
                    run_notify.notify_waiters();
                    return;
                }
            }
        }
    });
    AbortOnDrop(handle)
}

#[allow(clippy::too_many_arguments)]
pub async fn install_or_update_core(
    state: Arc<ToolchainRuntimeState>,
    platform_id: String,
    version: Option<String>,
    app: Option<&AppHandle>,
    sketch_dir: Option<String>,
    fqbn: Option<String>,
    allow_upgrade: bool,
    cancel: &ProcessCancel,
) -> Result<(), String> {
    install_queue::enqueue_and_wait(
        state,
        install_queue::CoreInstallJob {
            platform_id,
            version,
            sketch_dir,
            fqbn,
            allow_upgrade,
            paused: false,
            last_error: None,
        },
        app.cloned(),
        cancel,
    )
    .await
}

fn emit_stopped(
    state: &ToolchainRuntimeState,
    app: Option<&AppHandle>,
    platform_id: &str,
    pct: u8,
) -> String {
    if state.is_core_install_paused() {
        emit_core_progress(app, platform_id, "paused", "Core download paused.", pct);
        "Download paused.".to_string()
    } else {
        emit_core_progress(
            app,
            platform_id,
            "error",
            "Core installation cancelled.",
            100,
        );
        "Core installation cancelled by user.".to_string()
    }
}

pub(crate) async fn run_core_install_internal(
    state: Arc<ToolchainRuntimeState>,
    platform_id: String,
    version: Option<String>,
    app: Option<&AppHandle>,
    sketch_dir: Option<String>,
    fqbn: Option<String>,
    allow_upgrade: bool,
) -> Result<(), String> {
    let _guard = state
        .core_install_lock
        .try_lock()
        .map_err(|_| "Another hardware core installation is already in progress.".to_string())?;

    let policy = load_policy_async().await;
    crate::engine::policy::enforce_online_allowed(&policy, "board core installation")
        .map_err(|e| e.to_string())?;

    let cancel = ProcessCancel::from_flag(Arc::clone(&state.core_install_cancel))
        .with_notify(Arc::clone(&state.core_install_cancel_notify))
        .with_shutdown(state.shutdown_receiver());

    if state.is_core_install_cancelled() {
        return Err(emit_stopped(&state, app, &platform_id, 0));
    }

    let engine = state.engine();
    let trimmed_id = platform_id.trim();
    let requested_version = version.as_deref().map(str::trim).filter(|v| !v.is_empty());
    let target = match requested_version {
        Some(v) => format!("{}@{}", trimmed_id, v),
        None => trimmed_id.to_string(),
    };

    // Fast-path: if no explicit version/upgrade was requested and the core is already installed,
    // skip downloading massive multi-hundred-MB upgrades (e.g. esp32 v3.3.7 -> v4.0.0).
    if requested_version.is_none() && !allow_upgrade {
        if let Ok(cores) = bootstrap::get_installed_cores_cached(&state).await {
            if let Some(existing) = cores.iter().find(|c| c.id == trimmed_id && c.is_installed) {
                let ver = existing.installed_version.as_deref().unwrap_or("installed");
                emit_core_progress(
                    app,
                    &platform_id,
                    "done",
                    &format!("Core {} ({}) is already installed.", trimmed_id, ver),
                    100,
                );
                return Ok(());
            }
        }
    }

    if trimmed_id == "esp32:esp32" {
        let _ = manage_additional_board_urls("add".to_string(), Some(ESP32_INDEX_URL.to_string()))
            .await;
    } else if trimmed_id == "esp8266:esp8266" {
        let _ =
            manage_additional_board_urls("add".to_string(), Some(ESP8266_INDEX_URL.to_string()))
                .await;
    }

    if let Some(hint) = core_size_hint(trimmed_id) {
        emit_core_progress(app, &platform_id, "info", hint, 5);
    }

    emit_core_progress(
        app,
        &platform_id,
        "index",
        "Updating board package index...",
        15,
    );
    match run_streaming(
        ProcessSpec::arduino_cli(&engine.arduino_cli_path)
            .args(["core", "update-index", "--no-color"])
            .timeout(Duration::from_secs(60)),
        cancel.clone(),
        |_, _| {},
    )
    .await
    {
        Ok(idx_out) if !idx_out.success => {
            let err = idx_out.stderr.trim().to_string();
            if !err.is_empty() {
                emit_core_progress(app, &platform_id, "warning", &err, 25);
            }
        }
        Err(crate::engine::error::AppError::Timeout(_)) => {
            emit_core_progress(
                app,
                &platform_id,
                "warning",
                "Board index update timed out after 60s; continuing with cached index...",
                25,
            );
        }
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("cancelled") {
                return Err(emit_stopped(&state, app, &platform_id, 15));
            }
            return Err(format!(
                "Failed to run arduino-cli core update-index: {}",
                msg
            ));
        }
        _ => {}
    }

    if state.is_core_install_cancelled() {
        emit_core_progress(
            app,
            &platform_id,
            "error",
            "Core installation cancelled.",
            100,
        );
        return Err("Core installation cancelled by user.".to_string());
    }

    let effective_target =
        match install_queue::prefetch_core_archives(&state, trimmed_id, requested_version, app)
            .await
        {
            Ok(Some(resolved_ver)) if requested_version.is_none() => {
                format!("{}@{}", trimmed_id, resolved_ver)
            }
            Ok(_) => target.clone(),
            Err(_) => {
                if state.is_shutting_down() {
                    return Err("Core installation paused due to application exit.".to_string());
                }
                return Err(emit_stopped(&state, app, &platform_id, 25));
            }
        };

    if state.is_shutting_down() {
        return Err("Core installation paused due to application exit.".to_string());
    }
    if state.is_core_install_cancelled() {
        return Err(emit_stopped(&state, app, &platform_id, 30));
    }

    emit_core_progress(
        app,
        &platform_id,
        "download",
        &format!("Downloading & installing core {}...", effective_target),
        35,
    );

    let mut pct = 40u8;
    let mut last_emit = Instant::now() - Duration::from_secs(2);
    let mut last_msg = String::new();
    let start = Instant::now();
    let last_activity_ms = Arc::new(AtomicU64::new(0));
    let stall_timed_out = Arc::new(AtomicBool::new(false));
    let run_flag = Arc::new(AtomicBool::new(false));
    let run_notify = Arc::new(Notify::new());
    let run_cancel = ProcessCancel::from_flag(Arc::clone(&run_flag))
        .with_notify(Arc::clone(&run_notify))
        .with_shutdown(state.shutdown_receiver());

    let packager = trimmed_id
        .split_once(':')
        .map(|(p, _)| p)
        .unwrap_or(trimmed_id);
    let watch_roots = resolve_arduino_data_dirs()
        .into_iter()
        .flat_map(|dir| {
            [
                (dir.join("staging").join("packages"), false),
                (dir.join("tmp"), true),
                (dir.join("packages").join(packager), true),
            ]
        })
        .collect();
    let watchdog = spawn_stall_watchdog(
        Arc::clone(&state.core_install_cancel),
        Arc::clone(&state.core_install_cancel_notify),
        state.shutdown_receiver(),
        run_flag,
        run_notify,
        Arc::clone(&stall_timed_out),
        Arc::clone(&last_activity_ms),
        start,
        CORE_INSTALL_IDLE_TIMEOUT,
        watch_roots,
    );

    let stream_res = run_streaming(
        ProcessSpec::arduino_cli(&engine.arduino_cli_path)
            .args(["core", "install", &effective_target, "--no-color"])
            .timeout(CORE_INSTALL_MAX_DURATION),
        run_cancel,
        |source, line| {
            let clean = strip_ansi_simple(line).trim().to_string();
            if clean.is_empty() {
                return;
            }
            let elapsed_ms = start.elapsed().as_millis().min(u64::MAX as u128) as u64;
            last_activity_ms.store(elapsed_ms, Ordering::Relaxed);
            if clean != last_msg && last_emit.elapsed() >= Duration::from_millis(800) {
                if let Some(parsed_pct) = parse_cli_percentage(&clean) {
                    pct = parsed_pct;
                } else {
                    pct = (pct + 1).min(90);
                }
                let stage = match source {
                    StreamSource::Stdout => "install",
                    StreamSource::Stderr => "stderr",
                };
                if stage == "install" {
                    if let Ok(mut st) = state.queue_state.try_lock() {
                        st.progress.insert(
                            trimmed_id.to_string(),
                            crate::engine::toolchain::state::JobProgress {
                                pct,
                                message: clean.clone(),
                            },
                        );
                    }
                }
                emit_core_progress(app, &platform_id, stage, &clean, pct);
                last_emit = Instant::now();
                last_msg = clean;
            }
        },
    )
    .await;
    drop(watchdog);

    let out = match stream_res {
        Ok(o) => o,
        Err(e) => {
            if state.is_shutting_down() {
                return Err("Core installation paused due to application exit.".to_string());
            }
            if state.is_core_install_cancelled() {
                return Err(emit_stopped(&state, app, &platform_id, pct));
            }
            if stall_timed_out.load(Ordering::SeqCst) {
                let msg = format!(
                    "Timed out after {} minutes with no download or extraction progress while installing '{}'. Check your internet connection or disk space and retry.",
                    CORE_INSTALL_IDLE_TIMEOUT.as_secs() / 60,
                    effective_target
                );
                emit_core_progress(app, &platform_id, "error", &msg, 100);
                return Err(msg);
            }
            if matches!(e, crate::engine::error::AppError::Timeout(_)) {
                let msg = format!(
                    "Timed out after {} hours while installing '{}'. Retry to resume remaining packages.",
                    CORE_INSTALL_MAX_DURATION.as_secs() / 3600,
                    effective_target
                );
                emit_core_progress(app, &platform_id, "error", &msg, 100);
                return Err(msg);
            }
            let msg = e.to_string();
            emit_core_progress(app, &platform_id, "error", &msg, 100);
            return Err(msg);
        }
    };

    if !out.success {
        let msg = if out.stderr.trim().is_empty() {
            format!("Core install failed with status {:?}", out.exit_code)
        } else {
            out.stderr.trim().to_string()
        };
        emit_core_progress(app, &platform_id, "error", &msg, 100);
        return Err(msg);
    }

    state.invalidate_installed_cores();

    if let (Some(dir), Some(board_fqbn)) = (
        sketch_dir.filter(|s| !s.trim().is_empty()),
        fqbn.filter(|s| !s.trim().is_empty()),
    ) {
        emit_core_progress(
            app,
            &platform_id,
            "index",
            "Refreshing compile_commands.json...",
            95,
        );
        let _ = engine
            .generate_compile_commands(Path::new(&dir), &board_fqbn)
            .await;
    }

    emit_core_progress(
        app,
        &platform_id,
        "done",
        &format!("Core {} is ready.", effective_target),
        100,
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stall_watchdog_tolerates_disk_growth_and_fires_when_idle() {
        let dir = std::env::temp_dir().join(format!("fc_stall_wd_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let cancel_notify = Arc::new(Notify::new());
        let (_sd_tx, sd_rx) = watch::channel(false);
        let run_flag = Arc::new(AtomicBool::new(false));
        let run_notify = Arc::new(Notify::new());
        let stall_timed_out = Arc::new(AtomicBool::new(false));
        let last_activity_ms = Arc::new(AtomicU64::new(0));
        let guard = spawn_stall_watchdog(
            cancel_flag,
            cancel_notify,
            sd_rx,
            Arc::clone(&run_flag),
            run_notify,
            Arc::clone(&stall_timed_out),
            last_activity_ms,
            Instant::now(),
            Duration::from_millis(120),
            vec![(dir.clone(), true)],
        );

        // Disk activity before the idle window expires extends the deadline.
        tokio::time::sleep(Duration::from_millis(40)).await;
        fs::write(dir.join("extract.bin"), b"progress-chunk").unwrap();
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(!stall_timed_out.load(Ordering::SeqCst));
        assert!(!run_flag.load(Ordering::SeqCst));

        // Once disk and stdout both stay quiet past the idle window, stall fires.
        tokio::time::sleep(Duration::from_millis(260)).await;
        assert!(stall_timed_out.load(Ordering::SeqCst));
        assert!(run_flag.load(Ordering::SeqCst));
        drop(guard);
        let _ = fs::remove_dir_all(&dir);
    }
}
