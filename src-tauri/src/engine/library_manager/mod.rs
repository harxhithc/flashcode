pub mod catalog;
pub mod mutations;

use crate::engine::dependencies::{DependencyEngine, InstalledDirsFingerprint};
use crate::engine::platform::{atomic_write_json, managed_library_downloads_path};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Notify};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ArduinoLibrary {
    pub name: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maintainer: Option<String>,
    pub sentence: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paragraph: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub website: Option<String>,
    pub category: String,
    pub latest_version: String,
    pub available_versions: Vec<String>,
    pub is_installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_update: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibrarySearchResult {
    pub libraries: Vec<ArduinoLibrary>,
    pub total: usize,
    pub has_more: bool,
    pub offset: usize,
    #[serde(default)]
    pub catalog_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryMutationResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CatalogEntry {
    pub item: ArduinoLibrary,
    pub(crate) name_lower: String,
    pub(crate) token_lower: String,
    pub(crate) author_lower: String,
    pub(crate) sentence_lower: String,
    pub(crate) category_lower: String,
    pub(crate) provides_includes_lower: Vec<String>,
    pub(crate) popular_rank: u8,
}

pub(crate) struct CachedCatalog {
    pub(crate) entries: Vec<CatalogEntry>,
    pub(crate) by_name: HashMap<String, usize>,
    pub(crate) fetched_at: Instant,
}

pub(crate) struct CachedInstalled {
    pub(crate) items: Vec<ArduinoLibrary>,
    pub(crate) dirs_fp: InstalledDirsFingerprint,
    pub(crate) fetched_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryDownloadRecord {
    pub target: String,
    pub version: Option<String>,
    pub source: String,
    pub status: String,
    #[serde(default)]
    pub progress_pct: u8,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub error: Option<String>,
}

pub(crate) struct ActiveLibraryDownload {
    pub(crate) record: LibraryDownloadRecord,
    /// `(cancel_flag, cancel_notify, paused_flag)`
    pub(crate) cancel: Option<(Arc<AtomicBool>, Arc<Notify>, Arc<AtomicBool>)>,
}

pub(crate) fn load_library_downloads_from(path: &Path) -> HashMap<String, ActiveLibraryDownload> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    let list = serde_json::from_str::<Vec<LibraryDownloadRecord>>(&raw).unwrap_or_default();
    list.into_iter()
        .map(|mut rec| {
            if rec.status == "downloading" {
                rec.status = "paused".to_string();
                rec.message = "Paused on restart.".to_string();
            }
            let key = rec.target.clone();
            (
                key,
                ActiveLibraryDownload {
                    record: rec,
                    cancel: None,
                },
            )
        })
        .collect()
}

pub(crate) fn save_library_downloads_to(path: &Path, records: &[LibraryDownloadRecord]) {
    if records.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    let _ = atomic_write_json(path, records);
}

/// Owned library catalog & installed cache state managed by `AppState`.
pub struct LibraryCatalogState {
    pub(crate) catalog_cache: Mutex<Option<CachedCatalog>>,
    pub(crate) installed_cache: Mutex<Option<CachedInstalled>>,
    pub(crate) prewarm_started: Mutex<bool>,
    pub(crate) catalog_refresh_lock: Mutex<()>,
    pub(crate) downloads: StdMutex<HashMap<String, ActiveLibraryDownload>>,
}

impl LibraryCatalogState {
    pub fn new() -> Self {
        let downloads = load_library_downloads_from(&managed_library_downloads_path());
        Self {
            catalog_cache: Mutex::new(None),
            installed_cache: Mutex::new(None),
            prewarm_started: Mutex::new(false),
            catalog_refresh_lock: Mutex::new(()),
            downloads: StdMutex::new(downloads),
        }
    }

    pub(crate) fn snapshot_downloads(&self) -> Vec<LibraryDownloadRecord> {
        self.downloads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|d| d.record.clone())
            .collect()
    }

    pub(crate) fn persist_downloads(&self) {
        let records = self.snapshot_downloads();
        save_library_downloads_to(&managed_library_downloads_path(), &records);
    }

    pub(crate) async fn invalidate_installed_cache(&self) {
        DependencyEngine::invalidate_disk_installed_cache();
        let mut guard = self.installed_cache.lock().await;
        *guard = None;
    }
}

impl Default for LibraryCatalogState {
    fn default() -> Self {
        Self::new()
    }
}

pub(crate) const CATALOG_TTL: Duration = Duration::from_secs(600);
pub(crate) const INSTALLED_TTL: Duration = Duration::from_secs(30);
pub(crate) const DEFAULT_PAGE_LIMIT: usize = 10;
pub(crate) const MAX_PAGE_LIMIT: usize = 50;

pub use catalog::{
    filter_and_merge_libraries, get_installed_libraries, parse_catalog_libraries_json,
    parse_installed_libraries_json, prewarm_catalog, query_indexed_paginated, search_libraries,
    to_catalog_entry, LibraryQuery,
};
pub use mutations::{
    delete_library_download, install_library, install_library_git, install_library_git_tracked,
    install_library_tracked, install_library_zip, install_library_zip_tracked,
    pause_library_download, uninstall_library,
};

#[cfg(test)]
mod tests;
