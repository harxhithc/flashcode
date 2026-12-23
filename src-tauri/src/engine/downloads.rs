use crate::engine::error::AppError;
use crate::engine::http::load_policy_async;
use crate::engine::library_manager::{
    delete_library_download, install_library_git_tracked, install_library_tracked,
    install_library_zip_tracked, pause_library_download, LibraryCatalogState,
};
use crate::engine::platform::resolve_arduino_data_dirs;
use crate::engine::policy::enforce_online_allowed;
use crate::engine::toolchain::install_queue::{
    self, collect_archives_from_index, is_safe_archive_file_name,
};
use crate::engine::toolchain::state::ToolchainRuntimeState;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub id: String,
    pub kind: String,
    pub target: String,
    pub version: Option<String>,
    pub source: Option<String>,
    pub status: String,
    pub progress_pct: u8,
    pub message: String,
    pub error: Option<String>,
    pub bytes_on_disk: u64,
    pub resumable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadsSnapshot {
    pub items: Vec<DownloadItem>,
    pub total_staged_bytes: u64,
}

fn core_archive_file_names(
    data_dir: &Path,
    platform_id: &str,
    version: Option<&str>,
) -> HashSet<String> {
    let mut names = HashSet::new();
    let Some((packager, arch)) = platform_id.split_once(':') else {
        return names;
    };
    let Ok(entries) = fs::read_dir(data_dir) else {
        return names;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        if !(name.starts_with("package_") && name.ends_with("_index.json") && path.is_file()) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let Some((_, specs)) = collect_archives_from_index(&json, packager, arch, version) {
            for spec in specs {
                names.insert(spec.file_name);
            }
        }
    }
    names
}

fn core_part_bytes(data_dir: &Path, file_names: &HashSet<String>) -> u64 {
    let staging = data_dir.join("staging").join("packages");
    let mut total = 0u64;
    for name in file_names {
        let part = staging.join(format!("{}.part", name));
        if let Ok(meta) = fs::symlink_metadata(&part) {
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            }
        }
        let full = staging.join(name);
        if let Ok(meta) = fs::symlink_metadata(&full) {
            if meta.is_file() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn list_staged_files_in_roots(roots: &[PathBuf]) -> (Vec<DownloadItem>, u64) {
    let mut items = Vec::new();
    let mut total_bytes = 0u64;
    for root in roots {
        for subdir in ["packages", "libraries"] {
            let dir = root.join("staging").join(subdir);
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if !is_safe_archive_file_name(&name) {
                    continue;
                }
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !meta.is_file() {
                    continue;
                }
                let len = meta.len();
                total_bytes = total_bytes.saturating_add(len);
                let is_part = name.ends_with(".part");
                items.push(DownloadItem {
                    id: format!("staged:{}:{}", subdir, name),
                    kind: "staged".to_string(),
                    target: name,
                    version: None,
                    source: Some(subdir.to_string()),
                    status: if is_part { "paused" } else { "cached" }.to_string(),
                    progress_pct: if is_part { 0 } else { 100 },
                    message: if is_part {
                        "Partial archive".to_string()
                    } else {
                        "Cached archive".to_string()
                    },
                    error: None,
                    bytes_on_disk: len,
                    resumable: false,
                });
            }
        }
    }
    items.sort_by(|a, b| {
        b.bytes_on_disk
            .cmp(&a.bytes_on_disk)
            .then_with(|| a.target.cmp(&b.target))
    });
    (items, total_bytes)
}

fn remove_staged_file_safe(
    data_dirs: &[PathBuf],
    subdir: &str,
    file_name: &str,
) -> Result<bool, AppError> {
    if !matches!(subdir, "packages" | "libraries") {
        return Err(AppError::Io(format!("Invalid staging bucket '{}'", subdir)));
    }
    if !is_safe_archive_file_name(file_name) {
        return Err(AppError::Io("Invalid archive file name".to_string()));
    }
    let mut deleted = false;
    for root in data_dirs {
        let staging_dir = root.join("staging").join(subdir);
        let Ok(canon_dir) = fs::canonicalize(&staging_dir) else {
            continue;
        };
        let candidate = staging_dir.join(file_name);
        let Ok(meta) = fs::symlink_metadata(&candidate) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(AppError::Io(
                "Refusing to delete non-regular or symlinked file".to_string(),
            ));
        }
        let canon_file = fs::canonicalize(&candidate)
            .map_err(|e| AppError::Io(format!("Failed to resolve staged file: {}", e)))?;
        if !canon_file.starts_with(&canon_dir) {
            return Err(AppError::Io(
                "Refusing to delete file outside staging directory".to_string(),
            ));
        }
        fs::remove_file(&canon_file)
            .map_err(|e| AppError::Io(format!("Failed to remove '{}': {}", file_name, e)))?;
        deleted = true;
    }
    Ok(deleted)
}

fn status_rank(status: &str) -> u8 {
    match status {
        "downloading" => 0,
        "queued" => 1,
        "failed" => 2,
        "paused" => 3,
        _ => 4,
    }
}

pub async fn list_downloads(
    toolchain: &ToolchainRuntimeState,
    libraries: &LibraryCatalogState,
) -> Result<DownloadsSnapshot, AppError> {
    let data_dirs = resolve_arduino_data_dirs();
    let core_rows = {
        let st = toolchain.queue_state.lock().await;
        st.jobs
            .iter()
            .map(|job| {
                let is_active = st.active_id.as_deref() == Some(job.platform_id.as_str());
                let prog = st
                    .progress
                    .get(&job.platform_id)
                    .cloned()
                    .unwrap_or_default();
                let status = if is_active {
                    "downloading"
                } else if job.last_error.is_some() {
                    "failed"
                } else if job.paused {
                    "paused"
                } else {
                    "queued"
                };
                (job.clone(), status.to_string(), prog.pct, prog.message)
            })
            .collect::<Vec<_>>()
    };

    let lib_rows = libraries.snapshot_downloads();
    let (items, total_staged_bytes) = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for (job, status, pct, msg) in core_rows {
            let bytes = data_dirs
                .iter()
                .map(|dir| {
                    let names =
                        core_archive_file_names(dir, &job.platform_id, job.version.as_deref());
                    core_part_bytes(dir, &names)
                })
                .sum();
            let message = if !msg.is_empty() {
                msg
            } else {
                match status.as_str() {
                    "paused" => "Paused — ready to resume.".to_string(),
                    "failed" => "Failed — click Resume to retry.".to_string(),
                    "queued" => "Queued.".to_string(),
                    _ => "Downloading...".to_string(),
                }
            };
            out.push(DownloadItem {
                id: format!("core:{}", job.platform_id),
                kind: "core".to_string(),
                target: job.platform_id,
                version: job.version,
                source: None,
                status,
                progress_pct: pct,
                message,
                error: job.last_error,
                bytes_on_disk: bytes,
                resumable: true,
            });
        }
        for rec in lib_rows {
            out.push(DownloadItem {
                id: format!("lib:{}", rec.target),
                kind: "library".to_string(),
                target: rec.target,
                version: rec.version,
                source: Some(rec.source),
                status: rec.status,
                progress_pct: rec.progress_pct,
                message: rec.message,
                error: rec.error,
                bytes_on_disk: 0,
                resumable: true,
            });
        }
        out.sort_by(|a, b| {
            status_rank(&a.status)
                .cmp(&status_rank(&b.status))
                .then_with(|| a.target.cmp(&b.target))
        });
        let (staged, total) = list_staged_files_in_roots(&data_dirs);
        out.extend(staged);
        (out, total)
    })
    .await
    .map_err(|e| AppError::Toolchain(format!("Failed to list downloads: {}", e)))?;

    Ok(DownloadsSnapshot {
        items,
        total_staged_bytes,
    })
}

pub async fn pause_download(
    id: &str,
    toolchain: &ToolchainRuntimeState,
    libraries: &LibraryCatalogState,
    app: Option<&AppHandle>,
) -> Result<(), AppError> {
    if let Some(platform_id) = id.strip_prefix("core:") {
        if !install_queue::pause_core_job(toolchain, platform_id, app).await {
            return Err(AppError::NotFound(format!(
                "Core download '{}' not found",
                platform_id
            )));
        }
        return Ok(());
    }
    if let Some(target) = id.strip_prefix("lib:") {
        if !pause_library_download(libraries, target, app) {
            return Err(AppError::NotFound(format!(
                "Library download '{}' not found",
                target
            )));
        }
        return Ok(());
    }
    Err(AppError::Io(format!("Download '{}' cannot be paused", id)))
}

pub async fn resume_download(
    id: &str,
    toolchain: &Arc<ToolchainRuntimeState>,
    libraries: &Arc<LibraryCatalogState>,
    app: Option<AppHandle>,
) -> Result<(), AppError> {
    if let Some(platform_id) = id.strip_prefix("core:") {
        let policy = load_policy_async().await;
        enforce_online_allowed(&policy, "board core download resume")?;
        if !install_queue::resume_core_job(toolchain, platform_id, app).await {
            return Err(AppError::NotFound(format!(
                "Core download '{}' not found",
                platform_id
            )));
        }
        return Ok(());
    }
    if let Some(target) = id.strip_prefix("lib:") {
        let record = libraries
            .snapshot_downloads()
            .into_iter()
            .find(|r| r.target == target)
            .ok_or_else(|| {
                AppError::NotFound(format!("Library download '{}' not found", target))
            })?;
        if record.source != "zip" {
            let policy = load_policy_async().await;
            enforce_online_allowed(&policy, "library download resume")?;
        }
        let lib_state = Arc::clone(libraries);
        tokio::spawn(async move {
            let app_ref = app.as_ref();
            let _ = match record.source.as_str() {
                "git" => {
                    install_library_git_tracked(&lib_state, record.target, record.version, app_ref)
                        .await
                }
                "zip" => install_library_zip_tracked(&lib_state, record.target, app_ref).await,
                _ => {
                    install_library_tracked(&lib_state, record.target, record.version, app_ref)
                        .await
                }
            };
        });
        return Ok(());
    }
    Err(AppError::Io(format!("Download '{}' cannot be resumed", id)))
}

pub async fn delete_download(
    id: &str,
    toolchain: &ToolchainRuntimeState,
    libraries: &LibraryCatalogState,
    app: Option<&AppHandle>,
) -> Result<(), AppError> {
    let data_dirs = resolve_arduino_data_dirs();
    if let Some(platform_id) = id.strip_prefix("core:") {
        let removed = install_queue::delete_core_job(toolchain, platform_id, app).await;
        let pid = platform_id.to_string();
        let ver = removed.and_then(|j| j.version);
        tokio::task::spawn_blocking(move || {
            for dir in &data_dirs {
                let names = core_archive_file_names(dir, &pid, ver.as_deref());
                for name in names {
                    let _ = remove_staged_file_safe(
                        std::slice::from_ref(dir),
                        "packages",
                        &format!("{}.part", name),
                    );
                }
            }
        })
        .await
        .map_err(|e| AppError::Toolchain(format!("Failed deleting core partials: {}", e)))?;
        return Ok(());
    }
    if let Some(target) = id.strip_prefix("lib:") {
        let _ = delete_library_download(libraries, target, app);
        return Ok(());
    }
    if let Some(rest) = id.strip_prefix("staged:") {
        let Some((subdir, file_name)) = rest.split_once(':') else {
            return Err(AppError::Io(format!("Invalid staged download id '{}'", id)));
        };
        let sub = subdir.to_string();
        let fname = file_name.to_string();
        tokio::task::spawn_blocking(move || remove_staged_file_safe(&data_dirs, &sub, &fname))
            .await
            .map_err(|e| AppError::Toolchain(format!("Failed deleting staged archive: {}", e)))??;
        install_queue::emit_downloads_updated(app);
        return Ok(());
    }
    Err(AppError::Io(format!("Unknown download id '{}'", id)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remove_staged_file_safe_blocks_traversal_and_symlinks() {
        let root = std::env::temp_dir().join(format!("fc_dl_del_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let staging = root.join("staging").join("packages");
        fs::create_dir_all(&staging).unwrap();
        let valid = staging.join("esp32-core-4.0.0.zip.part");
        fs::write(&valid, b"partial").unwrap();
        let outside = root.join("secret.txt");
        fs::write(&outside, b"keep").unwrap();

        assert!(remove_staged_file_safe(
            std::slice::from_ref(&root),
            "other",
            "esp32-core-4.0.0.zip.part"
        )
        .is_err());
        assert!(
            remove_staged_file_safe(std::slice::from_ref(&root), "packages", "../secret.txt")
                .is_err()
        );
        assert!(remove_staged_file_safe(
            std::slice::from_ref(&root),
            "packages",
            "../../etc/passwd"
        )
        .is_err());
        #[cfg(unix)]
        {
            let link = staging.join("link.zip.part");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(remove_staged_file_safe(
                std::slice::from_ref(&root),
                "packages",
                "link.zip.part"
            )
            .is_err());
            assert!(outside.exists());
        }

        assert!(remove_staged_file_safe(
            std::slice::from_ref(&root),
            "packages",
            "esp32-core-4.0.0.zip.part"
        )
        .unwrap());
        assert!(!valid.exists());
        assert!(outside.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn list_staged_files_reports_partial_and_cached_sizes() {
        let root = std::env::temp_dir().join(format!("fc_dl_list_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let pkgs = root.join("staging").join("packages");
        let libs = root.join("staging").join("libraries");
        fs::create_dir_all(&pkgs).unwrap();
        fs::create_dir_all(&libs).unwrap();
        fs::write(pkgs.join("a.tar.gz.part"), vec![0u8; 100]).unwrap();
        fs::write(libs.join("b.zip"), vec![0u8; 250]).unwrap();

        let (items, total) = list_staged_files_in_roots(std::slice::from_ref(&root));
        assert_eq!(total, 350);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "staged:libraries:b.zip");
        assert_eq!(items[0].status, "cached");
        assert_eq!(items[1].id, "staged:packages:a.tar.gz.part");
        assert_eq!(items[1].status, "paused");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn library_downloads_load_marks_active_as_paused_on_restart() {
        use crate::engine::library_manager::{
            load_library_downloads_from, save_library_downloads_to, LibraryDownloadRecord,
        };
        let path = std::env::temp_dir().join(format!("fc_lib_dl_{}.json", std::process::id()));
        let _ = fs::remove_file(&path);
        let recs = vec![LibraryDownloadRecord {
            target: "lvgl".to_string(),
            version: Some("9.2.0".to_string()),
            source: "registry".to_string(),
            status: "downloading".to_string(),
            progress_pct: 40,
            message: "Downloading...".to_string(),
            error: None,
        }];
        save_library_downloads_to(&path, &recs);
        let loaded = load_library_downloads_from(&path);
        assert_eq!(loaded["lvgl"].record.status, "paused");
        save_library_downloads_to(&path, &[]);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn core_pause_startup_and_delete_preserve_queue_state() {
        use crate::engine::toolchain::install_queue::CoreInstallJob;

        let state = Arc::new(ToolchainRuntimeState::new());
        {
            let mut st = state.queue_state.lock().await;
            st.jobs.clear();
            st.jobs.push(CoreInstallJob {
                platform_id: "esp32:esp32".to_string(),
                version: Some("4.0.0".to_string()),
                sketch_dir: None,
                fqbn: None,
                allow_upgrade: false,
                paused: false,
                last_error: None,
            });
        }
        install_queue::pause_pending_jobs_on_startup(&state, None).await;
        {
            let st = state.queue_state.lock().await;
            assert!(st.jobs[0].paused);
            assert!(!st.worker_running);
        }
        let removed = install_queue::delete_core_job(&state, "esp32:esp32", None).await;
        assert_eq!(removed.unwrap().platform_id, "esp32:esp32");
        assert!(state.queue_state.lock().await.jobs.is_empty());
    }
}
