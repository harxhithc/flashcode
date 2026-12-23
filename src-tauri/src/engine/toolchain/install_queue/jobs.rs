use crate::engine::platform::{atomic_write_json, managed_install_queue_path};
use crate::engine::toolchain::state::QueueState;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoreInstallJob {
    pub platform_id: String,
    pub version: Option<String>,
    pub sketch_dir: Option<String>,
    pub fqbn: Option<String>,
    pub allow_upgrade: bool,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub last_error: Option<String>,
}

pub(crate) fn load_persisted_jobs_from(path: &Path) -> Vec<CoreInstallJob> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<CoreInstallJob>>(&raw).unwrap_or_default()
}

pub(crate) fn save_persisted_jobs_to(path: &Path, jobs: &[CoreInstallJob]) {
    if let Some(parent) = path.parent() {
        if let Err(e) = fs::create_dir_all(parent) {
            eprintln!(
                "[InstallQueue] Warning: failed to create queue directory '{}': {}",
                parent.display(),
                e
            );
            return;
        }
    }
    if jobs.is_empty() {
        if let Err(e) = fs::remove_file(path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                eprintln!(
                    "[InstallQueue] Warning: failed to remove empty queue file '{}': {}",
                    path.display(),
                    e
                );
            }
        }
        return;
    }
    if let Err(e) = atomic_write_json(path, jobs) {
        eprintln!(
            "[InstallQueue] Warning: failed to persist queue file '{}': {}",
            path.display(),
            e
        );
    }
}

pub(super) fn snapshot_ordered_jobs(state: &QueueState) -> Vec<CoreInstallJob> {
    let mut all = Vec::new();
    if let Some(active) = &state.active_id {
        if let Some(found) = state.jobs.iter().find(|j| j.platform_id == *active) {
            all.push(found.clone());
        }
    }
    for job in &state.jobs {
        if state.active_id.as_deref() != Some(job.platform_id.as_str()) {
            all.push(job.clone());
        }
    }
    all
}

pub(super) async fn persist_jobs_async(jobs: Vec<CoreInstallJob>) {
    let _ = tokio::task::spawn_blocking(move || {
        save_persisted_jobs_to(&managed_install_queue_path(), &jobs);
    })
    .await;
}
