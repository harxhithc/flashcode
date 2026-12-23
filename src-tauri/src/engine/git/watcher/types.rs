use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;
use tokio::task::JoinHandle;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitWorkspaceChangedEvent {
    pub window_label: String,
    pub sketch_dir: String,
    pub repo_root: Option<String>,
    pub reason: String,
    pub seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitWatchStatus {
    pub watching: bool,
    pub watched_dir: Option<String>,
    pub repo_root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RepoFingerprint {
    Missing,
    NotRepo { dir_sig: u64 },
    Repo { root: String, status_sig: u64 },
}

pub(super) struct WindowWatcherEntry {
    pub(super) raw_sketch_dir: String,
    pub(super) canonical_sketch_dir: PathBuf,
    pub(super) watch_root: PathBuf,
    pub(super) cancel: Arc<AtomicBool>,
    pub(super) wake: Arc<Notify>,
    pub(super) pending_reason: Arc<std::sync::Mutex<Option<String>>>,
    pub(super) task: JoinHandle<()>,
}

impl WindowWatcherEntry {
    pub(super) fn stop(self) {
        self.cancel.store(true, Ordering::SeqCst);
        self.wake.notify_waiters();
        self.task.abort();
    }
}

pub(super) type TestSink = Arc<dyn Fn(GitWorkspaceChangedEvent) + Send + Sync>;
