use super::super::repo::validate_sketch_dir_async;
use super::filters::{
    canonicalize_best_effort, is_virtual_sketch_dir, normalize_window_label, resolve_repo_root,
};
use super::types::{GitWatchStatus, GitWorkspaceChangedEvent, TestSink, WindowWatcherEntry};
use super::watch_loop::{run_watch_loop, WatchLoopCtx};
use super::GIT_WORKSPACE_CHANGED_EVENT;
use crate::engine::platform::emit_window_or_app;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::{Mutex, Notify};

/// Manages per-window real-time filesystem and `.git` metadata watchers so Source Control
/// updates immediately when files or repository state change on disk.
pub struct GitWatcherManager {
    entries: Mutex<HashMap<String, WindowWatcherEntry>>,
    seq_counter: AtomicU64,
    test_sink: std::sync::Mutex<Option<TestSink>>,
}

impl GitWatcherManager {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            seq_counter: AtomicU64::new(1),
            test_sink: std::sync::Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub(crate) fn set_test_sink(&self, sink: Option<TestSink>) {
        let mut guard = self.test_sink.lock().unwrap_or_else(|e| e.into_inner());
        *guard = sink;
    }

    pub(super) fn emit_change(
        &self,
        app: Option<&AppHandle>,
        window_label: &str,
        sketch_dir: &str,
        repo_root: Option<String>,
        reason: &str,
    ) {
        let seq = self.seq_counter.fetch_add(1, Ordering::Relaxed);
        let payload = GitWorkspaceChangedEvent {
            window_label: window_label.to_string(),
            sketch_dir: sketch_dir.to_string(),
            repo_root,
            reason: reason.to_string(),
            seq,
        };
        if let Some(sink) = self
            .test_sink
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            sink(payload.clone());
        }
        emit_window_or_app(
            app,
            Some(window_label),
            GIT_WORKSPACE_CHANGED_EVENT,
            payload,
        );
    }

    /// Starts or switches the active watcher for `window_label`.
    /// Passing an empty, virtual (`builtin/...`), or non-existent directory stops any active watcher.
    pub async fn watch_workspace(
        self: &Arc<Self>,
        window_label: &str,
        sketch_dir: &str,
        app: Option<AppHandle>,
    ) -> GitWatchStatus {
        let label = normalize_window_label(window_label);
        let trimmed = sketch_dir.trim();
        if trimmed.is_empty() || is_virtual_sketch_dir(trimmed) {
            self.unwatch_window(&label).await;
            return GitWatchStatus {
                watching: false,
                watched_dir: None,
                repo_root: None,
            };
        }

        let Ok(canonical_dir) = validate_sketch_dir_async(trimmed).await else {
            self.unwatch_window(&label).await;
            return GitWatchStatus {
                watching: false,
                watched_dir: None,
                repo_root: None,
            };
        };

        let repo_root_path = resolve_repo_root(&canonical_dir).await;
        let watch_root = repo_root_path
            .clone()
            .unwrap_or_else(|| canonical_dir.clone());

        {
            let guard = self.entries.lock().await;
            if let Some(existing) = guard.get(&label) {
                if existing.canonical_sketch_dir == canonical_dir
                    && existing.watch_root == watch_root
                    && !existing.task.is_finished()
                {
                    return GitWatchStatus {
                        watching: true,
                        watched_dir: Some(canonical_dir.to_string_lossy().to_string()),
                        repo_root: repo_root_path.map(|p| p.to_string_lossy().to_string()),
                    };
                }
            }
        }

        let prev = {
            let mut guard = self.entries.lock().await;
            guard.remove(&label)
        };
        if let Some(old) = prev {
            old.stop();
        }

        let cancel = Arc::new(AtomicBool::new(false));
        let wake = Arc::new(Notify::new());
        let pending_reason = Arc::new(std::sync::Mutex::new(None));
        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<()>();

        let manager = Arc::clone(self);
        let task_label = label.clone();
        let task_raw_dir = trimmed.to_string();
        let task_canon_dir = canonical_dir.clone();
        let task_watch_root = watch_root.clone();
        let task_cancel = Arc::clone(&cancel);
        let task_wake = Arc::clone(&wake);
        let task_reason = Arc::clone(&pending_reason);

        let task = tokio::spawn(async move {
            run_watch_loop(WatchLoopCtx {
                manager,
                app,
                window_label: task_label,
                raw_sketch_dir: task_raw_dir,
                canonical_sketch_dir: task_canon_dir,
                watch_root: task_watch_root,
                cancel: task_cancel,
                wake: task_wake,
                pending_reason: task_reason,
                ready_tx: Some(ready_tx),
            })
            .await;
        });

        {
            let mut guard = self.entries.lock().await;
            if let Some(race_old) = guard.insert(
                label,
                WindowWatcherEntry {
                    raw_sketch_dir: trimmed.to_string(),
                    canonical_sketch_dir: canonical_dir.clone(),
                    watch_root,
                    cancel,
                    wake,
                    pending_reason,
                    task,
                },
            ) {
                race_old.stop();
            }
        }

        let _ = tokio::time::timeout(Duration::from_secs(2), ready_rx).await;

        GitWatchStatus {
            watching: true,
            watched_dir: Some(canonical_dir.to_string_lossy().to_string()),
            repo_root: repo_root_path.map(|p| p.to_string_lossy().to_string()),
        }
    }

    /// Stops and cleans up the watcher associated with `window_label`.
    pub async fn unwatch_window(&self, window_label: &str) {
        let label = normalize_window_label(window_label);
        let removed = {
            let mut guard = self.entries.lock().await;
            guard.remove(&label)
        };
        if let Some(entry) = removed {
            entry.stop();
        }
    }

    /// Wakes any watcher whose watched workspace or repository contains `target_path`.
    pub async fn notify_path_changed(&self, target_path: &str, reason: &str) {
        let trimmed = target_path.trim();
        if trimmed.is_empty() || is_virtual_sketch_dir(trimmed) {
            return;
        }
        let target_canon = tokio::task::spawn_blocking({
            let owned = trimmed.to_string();
            move || canonicalize_best_effort(Path::new(&owned))
        })
        .await
        .unwrap_or_else(|_| std::path::PathBuf::from(trimmed));

        let guard = self.entries.lock().await;
        for entry in guard.values() {
            if target_canon.starts_with(&entry.watch_root)
                || target_canon.starts_with(&entry.canonical_sketch_dir)
                || entry.canonical_sketch_dir.starts_with(&target_canon)
                || entry.raw_sketch_dir == trimmed
            {
                if let Ok(mut pending) = entry.pending_reason.lock() {
                    *pending = Some(reason.to_string());
                }
                entry.wake.notify_waiters();
            }
        }
    }

    /// Stops all active workspace watchers during application shutdown.
    pub async fn shutdown(&self) {
        let drained: Vec<WindowWatcherEntry> = {
            let mut guard = self.entries.lock().await;
            guard.drain().map(|(_, entry)| entry).collect()
        };
        for entry in drained {
            entry.stop();
        }
    }
}

impl Default for GitWatcherManager {
    fn default() -> Self {
        Self::new()
    }
}
