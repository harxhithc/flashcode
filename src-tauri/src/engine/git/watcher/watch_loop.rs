use super::fingerprint::compute_repo_fingerprint;
#[cfg(not(any(target_os = "linux", target_os = "windows")))]
use super::fingerprint::hash_dir_entries;
#[cfg(target_os = "linux")]
use super::linux_inotify::LinuxInotifyWatcher;
use super::manager::GitWatcherManager;
use super::types::RepoFingerprint;
#[cfg(target_os = "windows")]
use super::windows_dir_watcher::WindowsDirWatcher;
#[cfg(not(target_os = "windows"))]
use super::FALLBACK_POLL_MS;
use super::{SAFETY_RESCAN_SECS, WATCH_DEBOUNCE_MS};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::Notify;

pub(super) struct WatchLoopCtx {
    pub manager: Arc<GitWatcherManager>,
    pub app: Option<AppHandle>,
    pub window_label: String,
    pub raw_sketch_dir: String,
    pub canonical_sketch_dir: PathBuf,
    pub watch_root: PathBuf,
    pub cancel: Arc<AtomicBool>,
    pub wake: Arc<Notify>,
    pub pending_reason: Arc<std::sync::Mutex<Option<String>>>,
    pub ready_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

pub(super) async fn run_watch_loop(ctx: WatchLoopCtx) {
    let WatchLoopCtx {
        manager,
        app,
        window_label,
        raw_sketch_dir,
        canonical_sketch_dir,
        watch_root,
        cancel,
        wake,
        pending_reason,
        ready_tx,
    } = ctx;
    let mut current_watch_root = watch_root;

    #[cfg(target_os = "linux")]
    let mut os_watcher = LinuxInotifyWatcher::new(&current_watch_root, &canonical_sketch_dir);

    #[cfg(target_os = "windows")]
    let mut os_watcher = WindowsDirWatcher::start(&current_watch_root, Arc::clone(&wake));

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    let mut last_meta_sig = {
        let root_clone = current_watch_root.clone();
        tokio::task::spawn_blocking(move || hash_dir_entries(&root_clone))
            .await
            .unwrap_or(0)
    };

    let mut last_fingerprint = compute_repo_fingerprint(&canonical_sketch_dir).await;
    if let RepoFingerprint::Repo { ref root, .. } = last_fingerprint {
        let repo_root_path = PathBuf::from(root);
        if repo_root_path != current_watch_root {
            current_watch_root = repo_root_path;
            #[cfg(target_os = "linux")]
            {
                os_watcher = LinuxInotifyWatcher::new(&current_watch_root, &canonical_sketch_dir);
            }
            #[cfg(target_os = "windows")]
            {
                os_watcher = WindowsDirWatcher::start(&current_watch_root, Arc::clone(&wake));
            }
        }
    }

    if let Some(tx) = ready_tx {
        let _ = tx.send(());
    }

    let mut needs_eval = false;
    let mut last_reason = String::from("fs");

    while !cancel.load(Ordering::SeqCst) {
        if needs_eval {
            tokio::time::sleep(Duration::from_millis(WATCH_DEBOUNCE_MS)).await;
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            // Drain any additional queued wakeups during debounce window
            if let Ok(mut pending) = pending_reason.lock() {
                if let Some(r) = pending.take() {
                    last_reason = r;
                }
            }
            #[cfg(target_os = "linux")]
            if let Some(w) = os_watcher.as_mut() {
                let _ = w.drain_events();
            }

            let next_fp = compute_repo_fingerprint(&canonical_sketch_dir).await;
            needs_eval = false;

            if next_fp != last_fingerprint {
                let repo_root_opt = match &next_fp {
                    RepoFingerprint::Repo { root, .. } => Some(root.clone()),
                    _ => None,
                };
                // Re-anchor OS watcher if repo_root appeared or changed (e.g. `git init` or `rm -rf .git`)
                let next_watch_root = repo_root_opt
                    .as_ref()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| canonical_sketch_dir.clone());
                if next_watch_root != current_watch_root {
                    current_watch_root = next_watch_root.clone();
                    #[cfg(target_os = "linux")]
                    {
                        os_watcher =
                            LinuxInotifyWatcher::new(&current_watch_root, &canonical_sketch_dir);
                    }
                    #[cfg(target_os = "windows")]
                    {
                        os_watcher =
                            WindowsDirWatcher::start(&current_watch_root, Arc::clone(&wake));
                    }
                } else {
                    // Refresh `.git` watches if `.git` was just initialized inside existing root
                    #[cfg(target_os = "linux")]
                    if let Some(w) = os_watcher.as_mut() {
                        w.refresh_tree_watches(&current_watch_root);
                    }
                }

                last_fingerprint = next_fp;
                manager.emit_change(
                    app.as_ref(),
                    &window_label,
                    &raw_sketch_dir,
                    repo_root_opt,
                    &last_reason,
                );
            }
            continue;
        }

        #[cfg(target_os = "linux")]
        {
            if let Some(watcher) = os_watcher.as_mut() {
                let safety_sleep = tokio::time::sleep(Duration::from_secs(SAFETY_RESCAN_SECS));
                tokio::pin!(safety_sleep);

                tokio::select! {
                    _ = wake.notified() => {
                        if let Ok(mut pending) = pending_reason.lock() {
                            if let Some(r) = pending.take() {
                                last_reason = r;
                            } else {
                                last_reason = "internal".to_string();
                            }
                        }
                        needs_eval = true;
                    }
                    ready_res = watcher.wait_readable() => {
                        let ready_ok = if let Ok(mut guard) = ready_res {
                            guard.clear_ready();
                            drop(guard);
                            true
                        } else {
                            false
                        };
                        if ready_ok {
                            if watcher.drain_events() {
                                last_reason = "fs".to_string();
                                needs_eval = true;
                            }
                        } else {
                            tokio::time::sleep(Duration::from_millis(FALLBACK_POLL_MS)).await;
                            needs_eval = true;
                        }
                    }
                    _ = &mut safety_sleep => {
                        last_reason = "rescan".to_string();
                        needs_eval = true;
                    }
                }
            } else {
                tokio::select! {
                    _ = wake.notified() => {
                        last_reason = "internal".to_string();
                        needs_eval = true;
                    }
                    _ = tokio::time::sleep(Duration::from_millis(FALLBACK_POLL_MS)) => {
                        last_reason = "poll".to_string();
                        needs_eval = true;
                    }
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            let _keep_alive = &os_watcher;
            let safety_sleep = tokio::time::sleep(Duration::from_secs(SAFETY_RESCAN_SECS));
            tokio::pin!(safety_sleep);
            tokio::select! {
                _ = wake.notified() => {
                    if let Ok(mut pending) = pending_reason.lock() {
                        last_reason = pending.take().unwrap_or_else(|| "fs".to_string());
                    } else {
                        last_reason = "fs".to_string();
                    }
                    needs_eval = true;
                }
                _ = &mut safety_sleep => {
                    last_reason = "rescan".to_string();
                    needs_eval = true;
                }
            }
        }

        #[cfg(not(any(target_os = "linux", target_os = "windows")))]
        {
            tokio::select! {
                _ = wake.notified() => {
                    if let Ok(mut pending) = pending_reason.lock() {
                        last_reason = pending.take().unwrap_or_else(|| "internal".to_string());
                    } else {
                        last_reason = "internal".to_string();
                    }
                    needs_eval = true;
                }
                _ = tokio::time::sleep(Duration::from_millis(FALLBACK_POLL_MS)) => {
                    let root_clone = current_watch_root.clone();
                    let next_meta = tokio::task::spawn_blocking(move || hash_dir_entries(&root_clone))
                        .await
                        .unwrap_or(0);
                    if next_meta != last_meta_sig {
                        last_meta_sig = next_meta;
                        last_reason = "fs".to_string();
                        needs_eval = true;
                    }
                }
            }
        }
    }
}
