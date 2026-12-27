mod download;
mod manifest;
#[cfg(test)]
mod tests;

use crate::engine::error::AppError;
use crate::engine::http::load_policy_async;
use crate::engine::platform::resolve_app_config_dir;
use download::{download_and_verify_resumable, DownloadJob, MAX_DOWNLOAD_ATTEMPTS};
use manifest::{build_updater_client, fetch_manifest_with_retry, map_updater_plugin_error};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const DEFAULT_CHECK_TIMEOUT_MS: u64 = 30_000;
const CHUNK_STALL_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterReleaseInfo {
    pub version: String,
    pub current_version: String,
    pub body: String,
    pub date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterDownloadResult {
    pub version: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub cache_hit: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgressEvent {
    pub version: String,
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub attempt: usize,
    pub max_attempts: usize,
    pub resumed: bool,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct StagedMeta {
    pub version: String,
    pub url: String,
    pub signature_sha256: String,
    pub etag: Option<String>,
    pub total_bytes: Option<u64>,
}

#[derive(Clone)]
struct StagedEntry {
    update: Update,
    bin_path: Option<PathBuf>,
    meta_path: Option<PathBuf>,
}

pub struct UpdaterManager {
    plugin_registered: AtomicBool,
    active: Mutex<Option<StagedEntry>>,
    op_lock: tokio::sync::Mutex<()>,
}

impl Default for UpdaterManager {
    fn default() -> Self {
        Self::new(false)
    }
}

impl UpdaterManager {
    pub fn new(plugin_registered: bool) -> Self {
        Self {
            plugin_registered: AtomicBool::new(plugin_registered),
            active: Mutex::new(None),
            op_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn set_plugin_registered(&self, registered: bool) {
        self.plugin_registered.store(registered, Ordering::Release);
    }

    async fn ensure_allowed(&self) -> Result<(), AppError> {
        let policy = load_policy_async().await;
        if policy.air_gapped_mode {
            return Err(AppError::PolicyBlocked(
                "Updates blocked: Enterprise Air-Gapped Mode is enabled.".to_string(),
            ));
        }
        if policy.disable_auto_update {
            return Err(AppError::PolicyBlocked(
                "Updates disabled by administrator governance policy.".to_string(),
            ));
        }
        if !self.plugin_registered.load(Ordering::Acquire) {
            return Err(AppError::PolicyBlocked(
                "Updater is inactive because FlashCode started in Air-Gapped Mode or with updates disabled. Restart FlashCode to enable updates."
                    .to_string(),
            ));
        }
        Ok(())
    }

    pub async fn check(
        &self,
        app: &AppHandle,
        timeout_ms: Option<u64>,
    ) -> Result<Option<UpdaterReleaseInfo>, AppError> {
        self.ensure_allowed().await?;
        let endpoints = read_configured_endpoints(app)?;
        let per_attempt_timeout = Duration::from_millis(
            timeout_ms
                .unwrap_or(DEFAULT_CHECK_TIMEOUT_MS)
                .clamp(5_000, 60_000),
        );
        let client = build_updater_client(true)?;
        let raw_json =
            fetch_manifest_with_retry(&client, &endpoints, per_attempt_timeout, true).await?;

        let cache_dir = resolve_cache_dir(app);
        let Some(raw_json) = raw_json else {
            prune_cache_dir(&cache_dir, None);
            *self.active.lock().unwrap_or_else(|e| e.into_inner()) = None;
            return Ok(None);
        };

        let updater = app
            .updater_builder()
            .build()
            .map_err(|e| AppError::InvalidInput(format!("Failed to initialize updater: {}", e)))?;
        let maybe_update = updater
            .restore_update(raw_json)
            .map_err(map_updater_plugin_error)?;

        let Some(update) = maybe_update else {
            prune_cache_dir(&cache_dir, None);
            *self.active.lock().unwrap_or_else(|e| e.into_inner()) = None;
            return Ok(None);
        };

        if update.download_url.scheme() != "https" {
            return Err(AppError::PolicyBlocked(format!(
                "Insecure update download URL rejected (HTTPS required): {}",
                update.download_url
            )));
        }

        let info = to_release_info(&update);
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        let same_staged = guard.as_ref().is_some_and(|existing| {
            existing.update.version == update.version
                && existing.update.download_url == update.download_url
                && existing.update.signature == update.signature
        });
        if !same_staged {
            *guard = Some(StagedEntry {
                update,
                bin_path: None,
                meta_path: None,
            });
        }
        Ok(Some(info))
    }

    pub async fn download(
        &self,
        app: &AppHandle,
        version: &str,
    ) -> Result<UpdaterDownloadResult, AppError> {
        self.ensure_allowed().await?;
        let _op = self.op_lock.lock().await;

        let update = {
            let guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard.as_ref().ok_or_else(|| {
                AppError::NotFound(
                    "No update is currently selected. Check for updates again.".to_string(),
                )
            })?;
            if entry.update.version != version {
                return Err(AppError::InvalidInput(format!(
                    "Requested update version '{}' does not match active release '{}'.",
                    version, entry.update.version
                )));
            }
            entry.update.clone()
        };

        let cache_dir = resolve_cache_dir(app);
        let cache_key = cache_stem(&update.version, update.download_url.as_str());
        let (part_path, bin_path, meta_path) = cache_paths(&cache_dir, &cache_key);
        let sig_hash = sha256_hex(update.signature.as_bytes());
        let keep_prefix = format!("{cache_key}.");
        prune_cache_dir(&cache_dir, Some(&keep_prefix));

        if let Some(len) = try_verify_cached_bin(&update, &bin_path, &meta_path, &sig_hash).await {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = guard.as_mut() {
                entry.bin_path = Some(bin_path);
                entry.meta_path = Some(meta_path);
            }
            emit_progress(
                app,
                UpdaterProgressEvent {
                    version: update.version.clone(),
                    phase: "verifying".to_string(),
                    downloaded_bytes: len,
                    total_bytes: len,
                    attempt: 1,
                    max_attempts: MAX_DOWNLOAD_ATTEMPTS,
                    resumed: false,
                    detail: Some("Verified existing cached package.".to_string()),
                },
            );
            return Ok(UpdaterDownloadResult {
                version: update.version,
                downloaded_bytes: len,
                total_bytes: len,
                cache_hit: true,
            });
        }

        let client = build_updater_client(true)?;
        let app_for_progress = app.clone();
        let update_for_verify = update.clone();
        let downloaded_len = download_and_verify_resumable(
            &client,
            DownloadJob {
                url: update.download_url.clone(),
                version: &update.version,
                signature_sha256: &sig_hash,
                part_path: &part_path,
                bin_path: &bin_path,
                meta_path: &meta_path,
                max_attempts: MAX_DOWNLOAD_ATTEMPTS,
                stall_timeout: CHUNK_STALL_TIMEOUT,
                backoff_base: Duration::from_secs(1),
            },
            move |bytes| {
                update_for_verify
                    .verify(bytes)
                    .map_err(map_updater_plugin_error)
            },
            move |evt| emit_progress(&app_for_progress, evt),
        )
        .await?;

        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.as_mut() {
            entry.bin_path = Some(bin_path);
            entry.meta_path = Some(meta_path);
        }

        Ok(UpdaterDownloadResult {
            version: update.version,
            downloaded_bytes: downloaded_len,
            total_bytes: downloaded_len,
            cache_hit: false,
        })
    }

    pub async fn install(&self, restart_after_install: bool) -> Result<(), AppError> {
        let _op = self.op_lock.lock().await;
        let (update, bin_path, meta_path) = {
            let guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard.as_ref().ok_or_else(|| {
                AppError::NotFound("No verified update package is currently staged.".to_string())
            })?;
            let bin = entry.bin_path.clone().ok_or_else(|| {
                AppError::NotFound(
                    "Update package has not finished downloading and verification.".to_string(),
                )
            })?;
            (entry.update.clone(), bin, entry.meta_path.clone())
        };

        let bin_for_install = bin_path.clone();
        tokio::task::spawn_blocking(move || -> Result<(), AppError> {
            let bytes = std::fs::read(&bin_for_install).map_err(|e| {
                AppError::NotFound(format!("Staged update file could not be read: {}", e))
            })?;
            update
                .restart_after_install(restart_after_install)
                .install(&bytes)
                .map_err(map_updater_plugin_error)
        })
        .await
        .map_err(|e| AppError::Io(format!("Failed to execute update installer: {}", e)))??;

        let mut cleanup = vec![bin_path.as_path()];
        if let Some(ref mp) = meta_path {
            cleanup.push(mp.as_path());
        }
        remove_files(&cleanup);

        *self.active.lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(())
    }

    pub async fn discard_staged(&self, app: &AppHandle) -> Result<(), AppError> {
        let _op = self.op_lock.lock().await;
        prune_cache_dir(&resolve_cache_dir(app), None);
        *self.active.lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(())
    }
}

async fn try_verify_cached_bin(
    update: &Update,
    bin_path: &Path,
    meta_path: &Path,
    sig_hash: &str,
) -> Option<u64> {
    if !bin_path.is_file() {
        return None;
    }
    let meta_ok = read_meta(meta_path).is_some_and(|m| {
        m.version == update.version
            && m.url == update.download_url.as_str()
            && m.signature_sha256 == sig_hash
    });
    if meta_ok {
        let verify_update = update.clone();
        let bin_clone = bin_path.to_path_buf();
        let res = tokio::task::spawn_blocking(move || -> Result<u64, AppError> {
            let bytes = std::fs::read(&bin_clone)?;
            verify_update
                .verify(&bytes)
                .map_err(map_updater_plugin_error)?;
            Ok(bytes.len() as u64)
        })
        .await;
        if let Ok(Ok(len)) = res {
            return Some(len);
        }
    }
    remove_files(&[bin_path, meta_path]);
    None
}

fn emit_progress(app: &AppHandle, event: UpdaterProgressEvent) {
    let _ = app.emit("updater-progress", event);
}

fn resolve_cache_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| resolve_app_config_dir().join("cache"))
        .join("updates")
}

fn read_configured_endpoints(app: &AppHandle) -> Result<Vec<Url>, AppError> {
    let plugin_cfg = app.config().plugins.0.get("updater").ok_or_else(|| {
        AppError::InvalidInput("Missing plugins.updater configuration.".to_string())
    })?;
    let raw_list = plugin_cfg
        .get("endpoints")
        .and_then(|v| v.as_array())
        .ok_or_else(|| {
            AppError::InvalidInput("Updater endpoints are not configured.".to_string())
        })?;

    let mut urls = Vec::new();
    for item in raw_list {
        let raw = item
            .as_str()
            .ok_or_else(|| AppError::InvalidInput("Invalid updater endpoint entry.".to_string()))?;
        let parsed = Url::parse(raw).map_err(|e| {
            AppError::InvalidInput(format!("Invalid updater endpoint '{}': {}", raw, e))
        })?;
        if parsed.scheme() != "https" {
            return Err(AppError::PolicyBlocked(format!(
                "Insecure updater endpoint rejected (HTTPS required): {}",
                raw
            )));
        }
        urls.push(parsed);
    }
    if urls.is_empty() {
        return Err(AppError::InvalidInput(
            "Updater endpoints list is empty.".to_string(),
        ));
    }
    Ok(urls)
}

fn to_release_info(update: &Update) -> UpdaterReleaseInfo {
    let date = update
        .raw_json
        .get("pub_date")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    UpdaterReleaseInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        body: update.body.clone().unwrap_or_else(|| {
            "A new release of FlashCode IDE is ready for installation.".to_string()
        }),
        date,
    }
}

pub(super) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

pub(super) fn sanitize_version_token(version: &str) -> String {
    let cleaned: String = version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

pub(super) fn cache_stem(version: &str, url: &str) -> String {
    format!(
        "{}-{}",
        sanitize_version_token(version),
        &sha256_hex(url.as_bytes())[..16]
    )
}

pub(super) fn cache_paths(cache_dir: &Path, stem: &str) -> (PathBuf, PathBuf, PathBuf) {
    (
        cache_dir.join(format!("{stem}.part")),
        cache_dir.join(format!("{stem}.bin")),
        cache_dir.join(format!("{stem}.meta.json")),
    )
}

pub(super) fn read_meta(path: &Path) -> Option<StagedMeta> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(super) fn remove_files(paths: &[&Path]) {
    for p in paths {
        let _ = std::fs::remove_file(p);
    }
}

pub(super) fn prune_cache_dir(cache_dir: &Path, keep_prefix: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(prefix) = keep_prefix {
            if name.starts_with(prefix) {
                continue;
            }
        }
        let _ = std::fs::remove_file(entry.path());
    }
}
