use crate::engine::process::ProcessCancel;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{watch, Notify};

pub(super) const MAX_CANCELLED_RUN_IDS: usize = 32;

struct ActiveBuildCancel {
    run_id: Option<String>,
    flag: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

#[derive(Default)]
struct BuildCancelInner {
    active: HashMap<String, ActiveBuildCancel>,
    cancelled_run_ids: VecDeque<String>,
}

fn normalize_run_id(run_id: Option<&str>) -> Option<String> {
    run_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// Atomic per-window and per-run cancellation registry for compile/upload operations.
#[derive(Default)]
pub(crate) struct BuildCancelRegistry {
    inner: StdMutex<BuildCancelInner>,
}

impl BuildCancelRegistry {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn begin(
        &self,
        window_label: Option<&str>,
        run_id: Option<&str>,
        shutdown_rx: watch::Receiver<bool>,
    ) -> ProcessCancel {
        let key = window_label.unwrap_or("main").to_string();
        let norm_run = normalize_run_id(run_id);
        let flag = Arc::new(AtomicBool::new(false));
        let notify = Arc::new(Notify::new());
        if let Ok(mut inner) = self.inner.lock() {
            if let Some(ref id) = norm_run {
                if let Some(pos) = inner.cancelled_run_ids.iter().position(|x| x == id) {
                    inner.cancelled_run_ids.remove(pos);
                    return ProcessCancel::from_flag(Arc::new(AtomicBool::new(true)))
                        .with_shutdown(shutdown_rx);
                }
            }
            if let Some(prev) = inner.active.insert(
                key,
                ActiveBuildCancel {
                    run_id: norm_run,
                    flag: Arc::clone(&flag),
                    notify: Arc::clone(&notify),
                },
            ) {
                prev.flag.store(true, Ordering::SeqCst);
                prev.notify.notify_waiters();
            }
        }
        ProcessCancel::from_flag(flag)
            .with_notify(notify)
            .with_shutdown(shutdown_rx)
    }

    pub(crate) fn cancel(&self, window_label: Option<&str>, run_id: Option<&str>) -> bool {
        let key = window_label.unwrap_or("main");
        let norm_run = normalize_run_id(run_id);
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if let Some(id) = norm_run {
            if let Some(entry) = inner.active.get(key) {
                if entry.run_id.as_deref() == Some(id.as_str()) {
                    entry.flag.store(true, Ordering::SeqCst);
                    entry.notify.notify_waiters();
                    return true;
                }
            }
            // Buffer unmatched run IDs so cancels racing ahead of IPC entry are never lost.
            if !inner.cancelled_run_ids.iter().any(|x| x == &id) {
                while inner.cancelled_run_ids.len() >= MAX_CANCELLED_RUN_IDS {
                    inner.cancelled_run_ids.pop_front();
                }
                inner.cancelled_run_ids.push_back(id);
            }
            return false;
        }
        if let Some(entry) = inner.active.get(key) {
            entry.flag.store(true, Ordering::SeqCst);
            entry.notify.notify_waiters();
            return true;
        }
        false
    }

    pub(crate) fn clear(&self, window_label: Option<&str>, cancel: &ProcessCancel) {
        let key = window_label.unwrap_or("main");
        let Some(expected) = cancel.flag_ptr() else {
            return;
        };
        if let Ok(mut inner) = self.inner.lock() {
            if inner
                .active
                .get(key)
                .is_some_and(|cur| Arc::ptr_eq(&cur.flag, expected))
            {
                inner.active.remove(key);
            }
        }
    }

    pub(crate) fn has_active(&self) -> bool {
        self.inner
            .lock()
            .map(|inner| !inner.active.is_empty())
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rx() -> watch::Receiver<bool> {
        watch::channel(false).1
    }

    #[test]
    fn cancel_before_begin_is_honored_without_disturbing_active_run() {
        let reg = BuildCancelRegistry::new();
        let active = reg.begin(Some("main"), Some("run-1"), rx());
        assert!(!reg.cancel(Some("main"), Some("run-2")));
        assert!(!active.is_cancelled());

        let pre_cancelled = reg.begin(Some("main"), Some("run-2"), rx());
        assert!(pre_cancelled.is_cancelled());
        assert!(!active.is_cancelled());

        reg.clear(Some("main"), &pre_cancelled);
        assert!(reg.has_active());
    }

    #[test]
    fn matching_run_id_and_legacy_none_cancel_active_entry_only() {
        let reg = BuildCancelRegistry::new();
        let run1 = reg.begin(Some("main"), Some("run-1"), rx());
        assert!(reg.cancel(Some("main"), Some("run-1")));
        assert!(run1.is_cancelled());
        reg.clear(Some("main"), &run1);

        let run2 = reg.begin(Some("main"), Some("run-2"), rx());
        assert!(!reg.cancel(Some("main"), Some("run-1")));
        assert!(!run2.is_cancelled());
        assert!(reg.cancel(Some("main"), None));
        assert!(run2.is_cancelled());
    }

    #[test]
    fn cancelled_run_id_buffer_is_bounded() {
        let reg = BuildCancelRegistry::new();
        for i in 0..(MAX_CANCELLED_RUN_IDS + 5) {
            assert!(!reg.cancel(Some("main"), Some(&format!("stale-{}", i))));
        }
        // Oldest IDs evicted; newest IDs still remembered.
        let evicted = reg.begin(Some("main"), Some("stale-0"), rx());
        assert!(!evicted.is_cancelled());
        let newest = reg.begin(
            Some("main"),
            Some(&format!("stale-{}", MAX_CANCELLED_RUN_IDS + 4)),
            rx(),
        );
        assert!(newest.is_cancelled());
    }
}
