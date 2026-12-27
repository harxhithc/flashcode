use super::jobs::{persist_jobs_async, snapshot_ordered_jobs, CoreInstallJob};
use crate::engine::process::ProcessCancel;
use crate::engine::toolchain::cores;
use crate::engine::toolchain::state::ToolchainRuntimeState;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub(crate) fn emit_downloads_updated(app: Option<&AppHandle>) {
    if let Some(a) = app {
        let _ = a.emit("downloads-updated", ());
    }
}

pub(crate) async fn wait_cancelled(cancel: &ProcessCancel) {
    let notify = cancel.notify_ptr();
    let mut srx = cancel.shutdown_rx();
    let poll = cancel.flag_ptr().is_some() && notify.is_none();
    loop {
        let n = notify.map(|n| n.notified());
        tokio::pin!(n);
        if let Some(pin) = n.as_mut().as_pin_mut() {
            pin.enable();
        }
        if cancel.is_cancelled() {
            return;
        }
        tokio::select! {
            _ = async { if let Some(pin) = n.as_mut().as_pin_mut() { pin.await; } }, if notify.is_some() => {}
            _ = async { if let Some(ref mut rx) = srx { let _ = rx.changed().await; } else { std::future::pending::<()>().await; } } => {}
            _ = tokio::time::sleep(Duration::from_millis(50)), if poll => {}
        }
    }
}

fn spawn_worker_if_needed(
    st: &mut crate::engine::toolchain::state::QueueState,
    state: &Arc<ToolchainRuntimeState>,
    app: Option<AppHandle>,
) {
    if !st.worker_running && st.jobs.iter().any(|j| !j.paused && j.last_error.is_none()) {
        st.worker_running = true;
        let worker_state = Arc::clone(state);
        tokio::spawn(async move {
            run_queue_worker(worker_state, app).await;
        });
    }
}

/// Clears active and unpaused queued jobs on an explicit user Cancel, preserving explicitly paused jobs.
pub async fn clear_jobs_on_user_cancel(state: &ToolchainRuntimeState) {
    let (waiters, remaining) = {
        let mut st = state.queue_state.lock().await;
        let active = st.active_id.clone();
        st.jobs
            .retain(|j| j.paused && active.as_deref() != Some(j.platform_id.as_str()));
        let kept_ids: std::collections::HashSet<String> =
            st.jobs.iter().map(|j| j.platform_id.clone()).collect();
        let w = st
            .waiters
            .iter_mut()
            .filter_map(|(k, list)| (!kept_ids.contains(k)).then(|| std::mem::take(list)))
            .collect::<Vec<_>>();
        st.waiters.retain(|k, _| kept_ids.contains(k));
        st.progress.retain(|k, _| kept_ids.contains(k));
        (w, snapshot_ordered_jobs(&st))
    };
    persist_jobs_async(remaining).await;
    for list in waiters {
        for tx in list {
            let _ = tx.send(Err("Core installation cancelled by user.".to_string()));
        }
    }
}

/// Marks persisted jobs as paused on startup so large downloads never auto-start at boot.
pub async fn pause_pending_jobs_on_startup(state: &ToolchainRuntimeState, app: Option<&AppHandle>) {
    let snapshot = {
        let mut st = state.queue_state.lock().await;
        let mut changed = false;
        for job in &mut st.jobs {
            if !job.paused {
                job.paused = true;
                changed = true;
            }
        }
        changed.then(|| snapshot_ordered_jobs(&st))
    };
    if let Some(jobs) = snapshot {
        persist_jobs_async(jobs).await;
        emit_downloads_updated(app);
    }
}

/// Pauses an active or queued core download while keeping its `.part` files and queue entry intact.
pub(crate) async fn pause_core_job(
    state: &ToolchainRuntimeState,
    platform_id: &str,
    app: Option<&AppHandle>,
) -> bool {
    let key = platform_id.trim();
    let (found, snapshot) = {
        let mut st = state.queue_state.lock().await;
        let Some(job) = st.jobs.iter_mut().find(|j| j.platform_id == key) else {
            return false;
        };
        job.paused = true;
        if st.active_id.as_deref() == Some(key) {
            state.pause_core_install_signal();
        }
        (true, snapshot_ordered_jobs(&st))
    };
    if found {
        persist_jobs_async(snapshot).await;
        emit_downloads_updated(app);
    }
    found
}

/// Resumes a paused or failed core download without clearing its `.part` files.
pub(crate) async fn resume_core_job(
    state: &Arc<ToolchainRuntimeState>,
    platform_id: &str,
    app: Option<AppHandle>,
) -> bool {
    let key = platform_id.trim();
    let snapshot = {
        let mut st = state.queue_state.lock().await;
        let Some(job) = st.jobs.iter_mut().find(|j| j.platform_id == key) else {
            return false;
        };
        job.paused = false;
        job.last_error = None;
        let snap = snapshot_ordered_jobs(&st);
        spawn_worker_if_needed(&mut st, state, app.clone());
        snap
    };
    persist_jobs_async(snapshot).await;
    state.queue_notify.notify_one();
    emit_downloads_updated(app.as_ref());
    true
}

/// Deletes a core download job (cancelling if active) and returns the removed job's metadata if present.
pub(crate) async fn delete_core_job(
    state: &ToolchainRuntimeState,
    platform_id: &str,
    app: Option<&AppHandle>,
) -> Option<CoreInstallJob> {
    let key = platform_id.trim();
    let (removed, waiters, snapshot) = {
        let mut st = state.queue_state.lock().await;
        let pos = st.jobs.iter().position(|j| j.platform_id == key)?;
        let job = st.jobs.remove(pos);
        if st.active_id.as_deref() == Some(key) {
            state.cancel_core_install();
        }
        st.progress.remove(key);
        let w = st.waiters.remove(key).unwrap_or_default();
        (job, w, snapshot_ordered_jobs(&st))
    };
    persist_jobs_async(snapshot).await;
    for tx in waiters {
        let _ = tx.send(Err("Download deleted by user.".to_string()));
    }
    emit_downloads_updated(app);
    Some(removed)
}

#[cfg(any(feature = "proprietary", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoreQueueStatus {
    Started,
    AlreadyActive,
    Paused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CoreEnqueueDetail {
    Started,
    Retried { previous_error: String },
    AlreadyActive { progress_pct: u8 },
    Paused,
}

/// Enqueues a background core install without attaching a cancellable waiter,
/// respecting an explicit user pause and retrying previously failed jobs.
pub(crate) async fn enqueue_background_with_detail(
    state: Arc<ToolchainRuntimeState>,
    platform_id: String,
    fqbn: Option<String>,
    app: Option<AppHandle>,
) -> CoreEnqueueDetail {
    let key = platform_id.trim().to_string();
    let (detail, jobs_to_persist) = {
        let mut st = state.queue_state.lock().await;
        if let Some(existing) = st.jobs.iter_mut().find(|j| j.platform_id == key) {
            if let Some(previous_error) = existing.last_error.take() {
                existing.paused = false;
                let snap = snapshot_ordered_jobs(&st);
                spawn_worker_if_needed(&mut st, &state, app.clone());
                (CoreEnqueueDetail::Retried { previous_error }, Some(snap))
            } else if existing.paused {
                (CoreEnqueueDetail::Paused, None)
            } else {
                let progress_pct = st.progress.get(&key).map_or(0, |p| p.pct);
                (CoreEnqueueDetail::AlreadyActive { progress_pct }, None)
            }
        } else {
            st.jobs.push(CoreInstallJob {
                platform_id: key.clone(),
                version: None,
                sketch_dir: None,
                fqbn,
                allow_upgrade: false,
                paused: false,
                last_error: None,
            });
            if st.active_id.is_some() {
                cores::emit_core_progress(
                    app.as_ref(),
                    &key,
                    "queued",
                    &format!("Queued '{}' behind active core installation...", key),
                    2,
                );
            }
            let snap = snapshot_ordered_jobs(&st);
            spawn_worker_if_needed(&mut st, &state, app.clone());
            (CoreEnqueueDetail::Started, Some(snap))
        }
    };

    if let Some(jobs) = jobs_to_persist {
        persist_jobs_async(jobs).await;
        state.queue_notify.notify_one();
        emit_downloads_updated(app.as_ref());
    }
    detail
}

#[cfg(any(feature = "proprietary", test))]
pub(crate) async fn enqueue_background_if_missing(
    state: Arc<ToolchainRuntimeState>,
    platform_id: String,
    fqbn: Option<String>,
    app: Option<AppHandle>,
) -> CoreQueueStatus {
    match enqueue_background_with_detail(state, platform_id, fqbn, app).await {
        CoreEnqueueDetail::Started | CoreEnqueueDetail::Retried { .. } => CoreQueueStatus::Started,
        CoreEnqueueDetail::AlreadyActive { .. } => CoreQueueStatus::AlreadyActive,
        CoreEnqueueDetail::Paused => CoreQueueStatus::Paused,
    }
}

/// Enqueues a core installation job (deduplicating or resuming paused/failed entries) and awaits completion.
pub async fn enqueue_and_wait(
    state: Arc<ToolchainRuntimeState>,
    job: CoreInstallJob,
    app: Option<AppHandle>,
    cancel: &ProcessCancel,
) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("Compilation cancelled.".to_string());
    }

    let key = job.platform_id.trim().to_string();
    let (tx, mut rx) = tokio::sync::oneshot::channel();

    let jobs_to_persist = {
        let mut st = state.queue_state.lock().await;
        let mut persist_snapshot = None;
        if let Some(existing) = st.jobs.iter_mut().find(|j| j.platform_id == key) {
            if existing.paused || existing.last_error.is_some() {
                existing.paused = false;
                existing.last_error = None;
                persist_snapshot = Some(snapshot_ordered_jobs(&st));
            }
        } else {
            st.jobs.push(CoreInstallJob {
                platform_id: key.clone(),
                paused: false,
                last_error: None,
                ..job
            });
            persist_snapshot = Some(snapshot_ordered_jobs(&st));
            if st.active_id.is_some() {
                cores::emit_core_progress(
                    app.as_ref(),
                    &key,
                    "queued",
                    &format!("Queued '{}' behind active core installation...", key),
                    2,
                );
            }
        }
        st.waiters.entry(key.clone()).or_default().push(tx);
        spawn_worker_if_needed(&mut st, &state, app.clone());
        persist_snapshot
    };

    if let Some(jobs) = jobs_to_persist {
        persist_jobs_async(jobs).await;
        emit_downloads_updated(app.as_ref());
    }

    state.queue_notify.notify_one();
    tokio::select! {
        res = &mut rx => res
            .unwrap_or_else(|_| Err("Core installation worker terminated unexpectedly.".to_string())),
        _ = wait_cancelled(cancel) => {
            rx.close();
            let jobs_to_persist = {
                let mut st = state.queue_state.lock().await;
                let remaining = if let Some(list) = st.waiters.get_mut(&key) {
                    list.retain(|sender| !sender.is_closed());
                    list.len()
                } else {
                    0
                };
                if remaining == 0 {
                    st.waiters.remove(&key);
                    let mut changed = false;
                    if let Some(job) = st.jobs.iter_mut().find(|j| j.platform_id == key) {
                        if !job.paused {
                            job.paused = true;
                            changed = true;
                        }
                    }
                    // Pause instead of hard-cancelling so aborting verify/agent preserves the download entry and .part files.
                    if st.active_id.as_deref() == Some(key.as_str()) {
                        state.pause_core_install_signal();
                    }
                    changed.then(|| snapshot_ordered_jobs(&st))
                } else {
                    None
                }
            };
            if let Some(jobs) = jobs_to_persist {
                persist_jobs_async(jobs).await;
                emit_downloads_updated(app.as_ref());
            }
            Err("Compilation cancelled.".to_string())
        }
    }
}

async fn run_queue_worker(state: Arc<ToolchainRuntimeState>, app: Option<AppHandle>) {
    loop {
        if state.is_shutting_down() {
            let mut st = state.queue_state.lock().await;
            st.active_id = None;
            st.worker_running = false;
            return;
        }

        let next_job = {
            let mut st = state.queue_state.lock().await;
            if let Some(job) = st
                .jobs
                .iter()
                .find(|j| !j.paused && j.last_error.is_none())
                .cloned()
            {
                st.active_id = Some(job.platform_id.clone());
                // Reset under the queue lock so cancels/pauses targeting this active job are never overwritten.
                state.reset_core_install_cancel();
                Some(job)
            } else {
                st.active_id = None;
                st.worker_running = false;
                None
            }
        };

        let Some(next_job) = next_job else {
            emit_downloads_updated(app.as_ref());
            return;
        };
        emit_downloads_updated(app.as_ref());

        let result = execute_single_job(Arc::clone(&state), &next_job, app.as_ref()).await;

        if state.is_shutting_down() {
            let mut st = state.queue_state.lock().await;
            st.active_id = None;
            st.worker_running = false;
            return;
        }

        let was_paused = state.is_core_install_paused();
        let was_cancelled = state.is_core_install_cancelled() && !was_paused;
        let (waiters, jobs_to_persist) = {
            let mut st = state.queue_state.lock().await;
            st.active_id = None;
            if was_paused {
                if let Some(j) = st
                    .jobs
                    .iter_mut()
                    .find(|j| j.platform_id == next_job.platform_id)
                {
                    j.paused = true;
                }
            } else if result.is_ok() || was_cancelled {
                st.jobs.retain(|j| j.platform_id != next_job.platform_id);
                st.progress.remove(&next_job.platform_id);
            } else if let Err(ref err) = result {
                if let Some(j) = st
                    .jobs
                    .iter_mut()
                    .find(|j| j.platform_id == next_job.platform_id)
                {
                    j.paused = true;
                    j.last_error = Some(err.clone());
                }
            }
            let snap = snapshot_ordered_jobs(&st);
            let w = st.waiters.remove(&next_job.platform_id).unwrap_or_default();
            (w, snap)
        };
        persist_jobs_async(jobs_to_persist).await;
        emit_downloads_updated(app.as_ref());

        let notify_res = if was_paused {
            Err("Download paused.".to_string())
        } else {
            result
        };
        for tx in waiters {
            let _ = tx.send(notify_res.clone());
        }
    }
}

async fn execute_single_job(
    state: Arc<ToolchainRuntimeState>,
    job: &CoreInstallJob,
    app: Option<&AppHandle>,
) -> Result<(), String> {
    if state.is_shutting_down() {
        return Err("Application is shutting down.".to_string());
    }
    if state.is_core_install_cancelled() {
        if state.is_core_install_paused() {
            return Err("Download paused.".to_string());
        }
        cores::emit_core_progress(
            app,
            &job.platform_id,
            "error",
            "Core installation cancelled.",
            100,
        );
        return Err("Core installation cancelled by user.".to_string());
    }
    cores::run_core_install_internal(
        state,
        job.platform_id.clone(),
        job.version.clone(),
        app,
        job.sketch_dir.clone(),
        job.fqbn.clone(),
        job.allow_upgrade,
    )
    .await
}
