#[cfg(feature = "proprietary")]
use crate::engine::attachments::AttachmentStore;
use crate::engine::git::GitWatcherManager;
use crate::engine::http::{build_http_client, build_local_http_client};
use crate::engine::library_manager::LibraryCatalogState;
use crate::engine::lsp::LspManager;
use crate::engine::ota::OtaDiscoveryManager;
use crate::engine::serial::SerialMonitorManager;
use crate::engine::toolchain::ToolchainRuntimeState;
use crate::engine::updater::UpdaterManager;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::Notify;

type CancelEntry = (Arc<AtomicBool>, Arc<Notify>);

/// Coordinates cancellation flags and async wakeups for active AI requests and agent tools.
pub struct AgentCancelManager {
    entries: Mutex<HashMap<String, CancelEntry>>,
}

impl AgentCancelManager {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// Registers `key` (or returns its existing `(flag, notify)` pair if still active).
    pub fn register(&self, key: &str) -> CancelEntry {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .entry(key.to_string())
            .or_insert_with(|| (Arc::new(AtomicBool::new(false)), Arc::new(Notify::new())))
            .clone()
    }

    /// Signals cancellation for `key` and wakes any waiting futures. Returns `true` if active.
    pub fn cancel(&self, key: &str) -> bool {
        let entry = self
            .entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(key)
            .cloned();
        if let Some((flag, notify)) = entry {
            flag.store(true, Ordering::SeqCst);
            notify.notify_waiters();
            true
        } else {
            false
        }
    }

    /// Removes `key` from the active cancellation map.
    pub fn unregister(&self, key: &str) {
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(key);
    }

    /// Removes `key` only if `flag` still matches the active entry and no other callers hold it.
    pub(crate) fn unregister_if_unused(&self, key: &str, flag: &Arc<AtomicBool>) {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((existing_flag, _)) = guard.get(key) {
            if Arc::ptr_eq(existing_flag, flag) && Arc::strong_count(existing_flag) <= 2 {
                guard.remove(key);
            }
        }
    }

    /// Signals cancellation for all active agent requests and wakes all waiters.
    pub fn cancel_all(&self) {
        let pairs: Vec<(Arc<AtomicBool>, Arc<Notify>)> = self
            .entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .cloned()
            .collect();
        for (flag, notify) in pairs {
            flag.store(true, Ordering::SeqCst);
            notify.notify_waiters();
        }
    }
}

impl Default for AgentCancelManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Application-wide managed runtime state registered with `tauri::Builder::manage`.
pub struct AppState {
    pub serial: Arc<SerialMonitorManager>,
    pub lsp: Arc<LspManager>,
    pub ota: Arc<OtaDiscoveryManager>,
    pub libraries: Arc<LibraryCatalogState>,
    pub toolchain: Arc<ToolchainRuntimeState>,
    pub updater: Arc<UpdaterManager>,
    pub agent_cancels: Arc<AgentCancelManager>,
    pub git_watcher: Arc<GitWatcherManager>,
    http: OnceLock<reqwest::Client>,
    local_http: OnceLock<reqwest::Client>,
    #[cfg(feature = "proprietary")]
    pub attachments: Arc<AttachmentStore>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            serial: Arc::new(SerialMonitorManager::new()),
            lsp: Arc::new(LspManager::new()),
            ota: Arc::new(OtaDiscoveryManager::new()),
            libraries: Arc::new(LibraryCatalogState::new()),
            toolchain: Arc::new(ToolchainRuntimeState::new()),
            updater: Arc::new(UpdaterManager::new(false)),
            agent_cancels: Arc::new(AgentCancelManager::new()),
            git_watcher: Arc::new(GitWatcherManager::new()),
            http: OnceLock::new(),
            local_http: OnceLock::new(),
            #[cfg(feature = "proprietary")]
            attachments: Arc::new(AttachmentStore::new()),
        }
    }

    /// Returns the lazily initialized HTTP client (deferred off the main-thread startup path).
    pub fn http(&self) -> &reqwest::Client {
        self.http.get_or_init(build_http_client)
    }

    /// Returns the lazily initialized proxy-bypassing HTTP client for local/loopback AI servers.
    pub fn local_http(&self) -> &reqwest::Client {
        self.local_http.get_or_init(build_local_http_client)
    }

    /// Deterministically shuts down background daemons, child processes, and serial port locks.
    pub async fn shutdown(&self) {
        self.agent_cancels.cancel_all();
        self.toolchain.signal_shutdown();
        self.git_watcher.shutdown().await;
        self.lsp.stop_all().await;
        self.ota.shutdown().await;
        self.serial.shutdown().await;
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn agent_cancel_manager_registers_cancels_and_unregisters() {
        let mgr = AgentCancelManager::new();
        assert!(!mgr.cancel("missing"));

        let (flag, notify) = mgr.register("req-1");
        assert!(!flag.load(Ordering::SeqCst));

        let (flag2, _) = mgr.register("req-1");
        assert!(Arc::ptr_eq(&flag, &flag2));

        let notified = notify.notified();
        assert!(mgr.cancel("req-1"));
        assert!(flag.load(Ordering::SeqCst));
        notified.await;

        mgr.unregister("req-1");
        assert!(!mgr.cancel("req-1"));
    }

    #[test]
    fn agent_cancel_manager_cancel_all_marks_every_entry() {
        let mgr = AgentCancelManager::new();
        let (f1, _) = mgr.register("a");
        let (f2, _) = mgr.register("b");
        mgr.cancel_all();
        assert!(f1.load(Ordering::SeqCst));
        assert!(f2.load(Ordering::SeqCst));
    }
}
