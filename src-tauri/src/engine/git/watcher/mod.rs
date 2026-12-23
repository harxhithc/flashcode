mod filters;
mod fingerprint;
#[cfg(target_os = "linux")]
mod linux_inotify;
mod manager;
mod types;
mod watch_loop;
#[cfg(target_os = "windows")]
mod windows_dir_watcher;

#[cfg(test)]
mod tests;

pub const GIT_WORKSPACE_CHANGED_EVENT: &str = "git-workspace-changed";
pub(super) const WATCH_DEBOUNCE_MS: u64 = 150;
#[cfg(not(target_os = "windows"))]
pub(super) const FALLBACK_POLL_MS: u64 = 750;
pub(super) const SAFETY_RESCAN_SECS: u64 = 10;
pub(super) const MAX_DIR_DEPTH: usize = 6;
#[cfg(target_os = "linux")]
pub(super) const MAX_INOTIFY_WATCHES: usize = 512;

pub use filters::{is_ignored_watch_path, is_virtual_sketch_dir, normalize_window_label};
pub use manager::GitWatcherManager;
pub use types::{GitWatchStatus, GitWorkspaceChangedEvent};
