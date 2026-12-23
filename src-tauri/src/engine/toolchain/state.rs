use super::cores::BoardCoreInfo;
use super::install_queue::{load_persisted_jobs_from, CoreInstallJob};
use super::{LastBuildArtifact, ToolchainEngine};
use crate::engine::compile_state::{self, CompileStateSnapshot};
use crate::engine::diagnostics::DiagnosticReport;
use crate::engine::memory_analyzer::MemoryReport;
use crate::engine::platform::{
    managed_arduino_config_path, managed_install_queue_path, resolve_arduino_data_dirs,
};
use crate::engine::process::ProcessCancel;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{watch, Mutex, Notify};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct PathFingerprint {
    pub(crate) exists: bool,
    pub(crate) mtime_nanos: u128,
    pub(crate) len: u64,
}

impl PathFingerprint {
    pub(crate) fn of(path: &Path) -> Self {
        match std::fs::metadata(path) {
            Ok(meta) => Self {
                exists: true,
                mtime_nanos: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0),
                len: if meta.is_file() { meta.len() } else { 0 },
            },
            Err(_) => Self {
                exists: false,
                mtime_nanos: 0,
                len: 0,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct CoreInventoryFingerprint {
    pub(crate) cli_path: PathBuf,
    pub(crate) cli: PathFingerprint,
    pub(crate) managed_config: PathFingerprint,
    pub(crate) hardware_digest: String,
}

fn feed_entry_meta(hasher: &mut Sha256, label: &str, path: &Path) {
    let fp = PathFingerprint::of(path);
    hasher.update(label.as_bytes());
    hasher.update([0u8, u8::from(fp.exists)]);
    hasher.update(fp.mtime_nanos.to_le_bytes());
    hasher.update(fp.len.to_le_bytes());
}

fn sorted_child_dirs(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if p.is_dir() {
                Some((e.file_name().to_string_lossy().into_owned(), p))
            } else {
                None
            }
        })
        .collect();
    dirs.sort_by(|a, b| a.0.cmp(&b.0));
    dirs
}

/// Deterministic digest over `packages/<vendor>/<subdir>/<group>/<version>` and `<leaf>`
/// so in-place vendor core/tool upgrades invalidate caches even when `packages/` mtime is unchanged.
pub(crate) fn digest_packages_subdir_in_roots(
    roots: &[PathBuf],
    subdir_name: &str,
    leaf_name: &str,
) -> String {
    let mut hasher = Sha256::new();
    for root in roots {
        let packages_dir = root.join("packages");
        feed_entry_meta(&mut hasher, &root.to_string_lossy(), &packages_dir);
        for (vendor, vendor_dir) in sorted_child_dirs(&packages_dir) {
            feed_entry_meta(&mut hasher, &vendor, &vendor_dir);
            let sub_dir = vendor_dir.join(subdir_name);
            feed_entry_meta(&mut hasher, subdir_name, &sub_dir);
            for (group, group_dir) in sorted_child_dirs(&sub_dir) {
                feed_entry_meta(&mut hasher, &group, &group_dir);
                for (version, ver_dir) in sorted_child_dirs(&group_dir) {
                    feed_entry_meta(&mut hasher, &version, &ver_dir);
                    feed_entry_meta(&mut hasher, leaf_name, &ver_dir.join(leaf_name));
                }
            }
        }
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{:02x}", byte);
    }
    hex
}

pub(crate) fn compute_core_inventory_fingerprint(cli_path: &Path) -> CoreInventoryFingerprint {
    let roots = resolve_arduino_data_dirs();
    CoreInventoryFingerprint {
        cli_path: cli_path.to_path_buf(),
        cli: PathFingerprint::of(cli_path),
        managed_config: PathFingerprint::of(&managed_arduino_config_path()),
        hardware_digest: digest_packages_subdir_in_roots(&roots, "hardware", "platform.txt"),
    }
}

pub(crate) fn compute_packages_tools_digest() -> String {
    let roots = resolve_arduino_data_dirs();
    digest_packages_subdir_in_roots(&roots, "tools", "bin")
}

pub(crate) struct InstalledCoreCache {
    pub(crate) fingerprint: CoreInventoryFingerprint,
    pub(crate) cores: Vec<BoardCoreInfo>,
}

type BuildCancelEntry = (Arc<AtomicBool>, Arc<Notify>);

#[derive(Debug, Clone, Default)]
pub(crate) struct JobProgress {
    pub(crate) pct: u8,
    pub(crate) message: String,
}

pub(crate) struct QueueState {
    pub(crate) jobs: Vec<CoreInstallJob>,
    pub(crate) active_id: Option<String>,
    pub(crate) worker_running: bool,
    pub(crate) waiters: HashMap<String, Vec<tokio::sync::oneshot::Sender<Result<(), String>>>>,
    pub(crate) progress: HashMap<String, JobProgress>,
}

/// Owned runtime state for toolchain builds, core provisioning, and resumable install queue.
pub struct ToolchainRuntimeState {
    engine: StdMutex<Option<Arc<ToolchainEngine>>>,
    pub(crate) installed_cores_cache: StdMutex<Option<InstalledCoreCache>>,
    pub(crate) core_list_lock: Mutex<()>,
    pub(crate) last_build_artifacts: StdMutex<HashMap<String, LastBuildArtifact>>,
    pub(crate) last_memory_reports: StdMutex<HashMap<String, MemoryReport>>,
    pub(crate) last_diagnostic_reports: StdMutex<HashMap<String, DiagnosticReport>>,
    pub(crate) last_compile_states: StdMutex<HashMap<String, CompileStateSnapshot>>,
    compile_state_write_seq: Arc<StdMutex<HashMap<String, u64>>>,
    compile_state_save_lock: Arc<StdMutex<()>>,
    pub(crate) provisioning_core: StdMutex<Option<String>>,
    pub(crate) core_install_lock: Mutex<()>,
    pub(crate) core_install_cancel: Arc<AtomicBool>,
    pub(crate) core_install_paused: AtomicBool,
    pub(crate) core_install_cancel_notify: Arc<Notify>,
    pub(crate) build_lock: Mutex<()>,
    pub(crate) active_build_cancels: StdMutex<HashMap<String, BuildCancelEntry>>,
    pub(crate) bg_compile_db_cancel: StdMutex<Option<BuildCancelEntry>>,
    pub(crate) shutting_down: AtomicBool,
    pub(crate) shutdown_tx: watch::Sender<bool>,
    config_ready_tx: watch::Sender<bool>,
    ui_shell_ready_tx: watch::Sender<bool>,
    starter_libs_active_tx: watch::Sender<bool>,
    pub(crate) queue_state: Arc<Mutex<QueueState>>,
    pub(crate) queue_notify: Arc<Notify>,
}

impl ToolchainRuntimeState {
    pub fn new() -> Self {
        let (shutdown_tx, _) = watch::channel(false);
        let (config_ready_tx, _) = watch::channel(false);
        let (ui_shell_ready_tx, _) = watch::channel(false);
        let (starter_libs_active_tx, _) = watch::channel(false);
        let initial_jobs = load_persisted_jobs_from(&managed_install_queue_path());
        Self {
            engine: StdMutex::new(None),
            installed_cores_cache: StdMutex::new(None),
            core_list_lock: Mutex::new(()),
            last_build_artifacts: StdMutex::new(HashMap::new()),
            last_memory_reports: StdMutex::new(HashMap::new()),
            last_diagnostic_reports: StdMutex::new(HashMap::new()),
            last_compile_states: StdMutex::new(HashMap::new()),
            compile_state_write_seq: Arc::new(StdMutex::new(HashMap::new())),
            compile_state_save_lock: Arc::new(StdMutex::new(())),
            provisioning_core: StdMutex::new(None),
            core_install_lock: Mutex::new(()),
            core_install_cancel: Arc::new(AtomicBool::new(false)),
            core_install_paused: AtomicBool::new(false),
            core_install_cancel_notify: Arc::new(Notify::new()),
            build_lock: Mutex::new(()),
            active_build_cancels: StdMutex::new(HashMap::new()),
            bg_compile_db_cancel: StdMutex::new(None),
            shutting_down: AtomicBool::new(false),
            shutdown_tx,
            config_ready_tx,
            ui_shell_ready_tx,
            starter_libs_active_tx,
            queue_state: Arc::new(Mutex::new(QueueState {
                jobs: initial_jobs,
                active_id: None,
                worker_running: false,
                waiters: HashMap::new(),
                progress: HashMap::new(),
            })),
            queue_notify: Arc::new(Notify::new()),
        }
    }

    pub(crate) fn mark_config_ready(&self) {
        self.config_ready_tx.send_replace(true);
    }

    pub(crate) async fn wait_for_config_ready(&self, timeout: Duration) {
        let mut rx = self.config_ready_tx.subscribe();
        if *rx.borrow() {
            return;
        }
        let _ = tokio::time::timeout(timeout, rx.wait_for(|&ready| ready)).await;
    }

    pub(crate) fn mark_ui_shell_ready(&self) {
        self.ui_shell_ready_tx.send_replace(true);
    }

    pub(crate) async fn wait_for_ui_shell_ready(&self, timeout: Duration) {
        let mut rx = self.ui_shell_ready_tx.subscribe();
        if *rx.borrow() {
            return;
        }
        let _ = tokio::time::timeout(timeout, rx.wait_for(|&ready| ready)).await;
    }

    pub(crate) fn set_starter_libs_active(&self, active: bool) {
        self.starter_libs_active_tx.send_replace(active);
    }

    pub(crate) fn is_starter_libs_active(&self) -> bool {
        *self.starter_libs_active_tx.borrow()
    }

    pub(crate) async fn wait_for_starter_libs_if_active(
        &self,
        cancel: &ProcessCancel,
        timeout: Duration,
    ) -> Result<bool, String> {
        let mut rx = self.starter_libs_active_tx.subscribe();
        if !*rx.borrow() {
            return Ok(false);
        }
        // Wake deferred extraction immediately when a user compiles before UI-ready fallback.
        self.mark_ui_shell_ready();
        let deadline = tokio::time::Instant::now() + timeout;
        let mut shutdown_rx = self.shutdown_receiver();
        loop {
            if *shutdown_rx.borrow() || cancel.flag_ptr().is_some_and(|f| f.load(Ordering::SeqCst))
            {
                return Err("Compilation cancelled.".to_string());
            }
            if !*rx.borrow() {
                return Ok(true);
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Ok(true);
            }
            tokio::select! {
                _ = rx.changed() => {}
                _ = shutdown_rx.changed() => {}
                _ = tokio::time::sleep(remaining.min(Duration::from_millis(50))) => {}
            }
        }
    }

    /// Returns a lazily cached `ToolchainEngine`, rebuilding only if `arduino-cli` disappeared.
    pub fn engine(&self) -> Arc<ToolchainEngine> {
        let mut guard = self.engine.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref cached) = *guard {
            if cached.arduino_cli_path.is_file() {
                return Arc::clone(cached);
            }
        }
        let fresh = Arc::new(ToolchainEngine::new());
        if fresh.arduino_cli_path.is_file() {
            *guard = Some(Arc::clone(&fresh));
        }
        fresh
    }

    pub fn invalidate_installed_cores(&self) {
        if let Ok(mut guard) = self.installed_cores_cache.lock() {
            *guard = None;
        }
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    pub fn shutdown_receiver(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    /// Signals application shutdown so active core downloads/installs stop cleanly while
    /// preserving `install-queue.json` and `.part` files for resume on next launch.
    pub fn signal_shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        self.shutdown_tx.send_replace(true);
    }

    pub fn cancel_core_install(&self) {
        self.core_install_paused.store(false, Ordering::SeqCst);
        self.core_install_cancel.store(true, Ordering::SeqCst);
        self.core_install_cancel_notify.notify_waiters();
    }

    pub fn pause_core_install_signal(&self) {
        self.core_install_paused.store(true, Ordering::SeqCst);
        self.core_install_cancel.store(true, Ordering::SeqCst);
        self.core_install_cancel_notify.notify_waiters();
    }

    pub fn is_core_install_paused(&self) -> bool {
        self.core_install_paused.load(Ordering::SeqCst)
    }

    pub fn is_core_install_cancelled(&self) -> bool {
        self.core_install_cancel.load(Ordering::SeqCst)
    }

    pub fn reset_core_install_cancel(&self) {
        self.core_install_paused.store(false, Ordering::SeqCst);
        self.core_install_cancel.store(false, Ordering::SeqCst);
    }

    /// Cancels any active compile/upload on `window_label` (and any background
    /// `compile_commands.json` generation) and returns a fresh `ProcessCancel` token.
    pub fn begin_build_cancel(&self, window_label: Option<&str>) -> ProcessCancel {
        self.cancel_bg_compile_db();
        let key = window_label.unwrap_or("main").to_string();
        let flag = Arc::new(AtomicBool::new(false));
        let notify = Arc::new(Notify::new());
        if let Ok(mut guard) = self.active_build_cancels.lock() {
            if let Some((prev_flag, prev_notify)) =
                guard.insert(key, (Arc::clone(&flag), Arc::clone(&notify)))
            {
                prev_flag.store(true, Ordering::SeqCst);
                prev_notify.notify_waiters();
            }
        }
        ProcessCancel::from_flag(flag)
            .with_notify(notify)
            .with_shutdown(self.shutdown_receiver())
    }

    pub fn has_active_build(&self) -> bool {
        self.active_build_cancels
            .lock()
            .map(|g| !g.is_empty())
            .unwrap_or(false)
    }

    pub fn begin_bg_compile_db_cancel(&self) -> ProcessCancel {
        let flag = Arc::new(AtomicBool::new(false));
        let notify = Arc::new(Notify::new());
        if let Ok(mut guard) = self.bg_compile_db_cancel.lock() {
            if let Some((prev_flag, prev_notify)) =
                guard.replace((Arc::clone(&flag), Arc::clone(&notify)))
            {
                prev_flag.store(true, Ordering::SeqCst);
                prev_notify.notify_waiters();
            }
        }
        ProcessCancel::from_flag(flag)
            .with_notify(notify)
            .with_shutdown(self.shutdown_receiver())
    }

    pub fn cancel_bg_compile_db(&self) -> bool {
        if let Ok(mut guard) = self.bg_compile_db_cancel.lock() {
            if let Some((flag, notify)) = guard.take() {
                flag.store(true, Ordering::SeqCst);
                notify.notify_waiters();
                return true;
            }
        }
        false
    }

    pub fn clear_bg_compile_db_cancel(&self, cancel: &ProcessCancel) {
        let Some(expected) = cancel.flag_ptr() else {
            return;
        };
        if let Ok(mut guard) = self.bg_compile_db_cancel.lock() {
            if guard
                .as_ref()
                .is_some_and(|(cur, _)| Arc::ptr_eq(cur, expected))
            {
                *guard = None;
            }
        }
    }

    /// Signals cancellation for any active compile/upload on `window_label`.
    pub fn cancel_build(&self, window_label: Option<&str>) -> bool {
        let key = window_label.unwrap_or("main");
        if let Ok(guard) = self.active_build_cancels.lock() {
            if let Some((flag, notify)) = guard.get(key) {
                flag.store(true, Ordering::SeqCst);
                notify.notify_waiters();
                return true;
            }
        }
        false
    }

    /// Clears the active build cancellation token for `window_label` only if it still matches `cancel`.
    pub fn clear_build_cancel(&self, window_label: Option<&str>, cancel: &ProcessCancel) {
        let key = window_label.unwrap_or("main");
        let Some(expected) = cancel.flag_ptr() else {
            return;
        };
        if let Ok(mut guard) = self.active_build_cancels.lock() {
            if guard
                .get(key)
                .is_some_and(|(cur, _)| Arc::ptr_eq(cur, expected))
            {
                guard.remove(key);
            }
        }
    }

    pub fn current_provisioning_core(&self) -> Option<String> {
        self.provisioning_core.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_provisioning_core(&self, core: Option<String>) {
        if let Ok(mut g) = self.provisioning_core.lock() {
            *g = core;
        }
    }

    pub fn record_last_build_artifact(&self, window_label: &str, artifact: LastBuildArtifact) {
        if let Ok(mut guard) = self.last_build_artifacts.lock() {
            guard.insert(window_label.to_string(), artifact);
        }
    }

    pub fn get_last_build_artifact(&self, window_label: &str) -> Option<LastBuildArtifact> {
        self.last_build_artifacts
            .lock()
            .ok()?
            .get(window_label)
            .cloned()
    }

    pub fn record_last_memory_report(&self, window_label: &str, report: MemoryReport) {
        if let Ok(mut guard) = self.last_memory_reports.lock() {
            guard.insert(window_label.to_string(), report);
        }
    }

    pub fn get_last_memory_report(&self, window_label: &str) -> Option<MemoryReport> {
        self.last_memory_reports
            .lock()
            .ok()?
            .get(window_label)
            .cloned()
    }

    pub fn record_last_diagnostic_report(&self, window_label: &str, report: DiagnosticReport) {
        if let Ok(mut guard) = self.last_diagnostic_reports.lock() {
            guard.insert(window_label.to_string(), report);
        }
    }

    pub fn get_last_diagnostic_report(&self, window_label: &str) -> Option<DiagnosticReport> {
        self.last_diagnostic_reports
            .lock()
            .ok()?
            .get(window_label)
            .cloned()
    }

    fn workspace_key(sketch_dir: &Path) -> String {
        std::fs::canonicalize(sketch_dir)
            .unwrap_or_else(|_| sketch_dir.to_path_buf())
            .to_string_lossy()
            .to_string()
    }

    /// Caches the latest compile result immediately and returns a persistence task
    /// whose write is guarded by a monotonic per-workspace sequence number.
    pub fn record_compile_state(
        &self,
        sketch_dir: &Path,
        snapshot: CompileStateSnapshot,
    ) -> impl FnOnce() + Send + 'static {
        let key = Self::workspace_key(sketch_dir);
        let seq = {
            let mut seq_guard = self
                .compile_state_write_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let entry = seq_guard.entry(key.clone()).or_insert(0);
            *entry += 1;
            *entry
        };
        if let Ok(mut guard) = self.last_compile_states.lock() {
            guard.insert(key.clone(), snapshot.clone());
        }
        let dir = sketch_dir.to_path_buf();
        let seq_map = Arc::clone(&self.compile_state_write_seq);
        let save_lock = Arc::clone(&self.compile_state_save_lock);
        move || {
            let _save_guard = save_lock.lock().unwrap_or_else(|e| e.into_inner());
            let is_latest = seq_map
                .lock()
                .ok()
                .and_then(|g| g.get(&key).copied())
                .is_some_and(|latest| latest == seq);
            if is_latest {
                let _ = compile_state::save(&dir, &snapshot);
            }
        }
    }

    /// Returns the latest compile result for a workspace, hydrating from disk
    /// when the in-memory cache is cold (e.g. after an app restart).
    pub fn get_compile_state(&self, sketch_dir: &Path) -> Option<CompileStateSnapshot> {
        let key = Self::workspace_key(sketch_dir);
        if let Some(cached) = self
            .last_compile_states
            .lock()
            .ok()
            .and_then(|guard| guard.get(&key).cloned())
        {
            return Some(cached);
        }
        let loaded = compile_state::load(sketch_dir)?;
        if let Ok(mut guard) = self.last_compile_states.lock() {
            guard.insert(key, loaded.clone());
        }
        Some(loaded)
    }

    /// Drops the persisted and cached compile result for a workspace.
    pub fn clear_compile_state(&self, sketch_dir: &Path) -> Result<(), String> {
        let key = Self::workspace_key(sketch_dir);
        {
            let mut seq_guard = self
                .compile_state_write_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let entry = seq_guard.entry(key.clone()).or_insert(0);
            *entry += 1;
        }
        if let Ok(mut guard) = self.last_compile_states.lock() {
            guard.remove(&key);
        }
        let _save_guard = self
            .compile_state_save_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        compile_state::clear(sketch_dir)
    }
}

impl Default for ToolchainRuntimeState {
    fn default() -> Self {
        Self::new()
    }
}
