use super::super::{ArduinoLibrary, CatalogEntry};
use super::index_entries::{build_catalog_entries_from_index, DiskLibraryIndexFile};
use super::parsers::to_catalog_entry_with_includes;
use crate::engine::dependencies::{
    registry_index_cache_path, store_registry_index_in_mem, LibraryIndexFileMeta, RegistryIndex,
    RegistryIndexDiskEntry, RegistryIndexDiskFile, INDEX_REBUILD_LOCK,
};
use crate::engine::perf_trace;
use crate::engine::platform::{
    atomic_write_json, resolve_app_config_dir, resolve_arduino_data_dirs,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const LIB_CATALOG_CACHE_VERSION: u32 = 2;

#[cfg(test)]
static INDEX_PARSE_COUNTS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, usize>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

#[cfg(test)]
pub(crate) fn index_parse_count_for(path: &Path) -> usize {
    INDEX_PARSE_COUNTS
        .lock()
        .ok()
        .and_then(|g| g.get(path).copied())
        .unwrap_or(0)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedCatalogDiskRecord {
    item: ArduinoLibrary,
    #[serde(default)]
    provides_includes: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedCatalogDiskFile {
    version: u32,
    #[serde(flatten)]
    meta: LibraryIndexFileMeta,
    entries: Vec<CachedCatalogDiskRecord>,
}

pub(crate) fn lib_catalog_cache_path(cache_dir: &Path) -> PathBuf {
    cache_dir.join("lib_catalog_v2.json")
}

fn read_disk_catalog_cache(
    cache_path: &Path,
    expected_meta: &LibraryIndexFileMeta,
) -> Option<Vec<CatalogEntry>> {
    let file = File::open(cache_path).ok()?;
    let cached: CachedCatalogDiskFile = serde_json::from_reader(BufReader::new(file)).ok()?;
    if cached.version != LIB_CATALOG_CACHE_VERSION
        || &cached.meta != expected_meta
        || cached.entries.is_empty()
    {
        return None;
    }
    Some(
        cached
            .entries
            .into_iter()
            .map(|rec| to_catalog_entry_with_includes(rec.item, rec.provides_includes))
            .collect(),
    )
}

fn write_disk_catalog_cache(
    cache_path: &Path,
    meta: &LibraryIndexFileMeta,
    entries: &[CatalogEntry],
) {
    let disk_file = CachedCatalogDiskFile {
        version: LIB_CATALOG_CACHE_VERSION,
        meta: meta.clone(),
        entries: entries
            .iter()
            .map(|e| CachedCatalogDiskRecord {
                item: e.item.clone(),
                provides_includes: e.provides_includes_lower.clone(),
            })
            .collect(),
    };
    let write_t0 = perf_trace::now();
    let ok = atomic_write_json(cache_path, &disk_file).is_ok();
    perf_trace::finish(
        write_t0,
        "catalog.disk_cache_write",
        "startup",
        json!({ "ok": ok, "entries": entries.len() }),
    );
}

/// Parses `library_index.json` once via streaming `BufReader` and atomically persists both
/// `lib_catalog_v2.json` and the compact `registry_index_v1.json`.
/// Caller must hold `INDEX_REBUILD_LOCK`.
pub(crate) fn rebuild_index_caches_locked(
    index_path: &Path,
    cache_dir: &Path,
    meta: &LibraryIndexFileMeta,
) -> Option<(Vec<CatalogEntry>, Arc<RegistryIndex>)> {
    let parse_t0 = perf_trace::now();
    let file = File::open(index_path).ok()?;
    let parsed = serde_json::from_reader::<_, DiskLibraryIndexFile>(BufReader::new(file)).ok()?;
    #[cfg(test)]
    if let Ok(mut counts) = INDEX_PARSE_COUNTS.lock() {
        *counts.entry(index_path.to_path_buf()).or_insert(0) += 1;
    }
    let entries = build_catalog_entries_from_index(parsed);
    perf_trace::finish(
        parse_t0,
        "catalog.prewarm_index_parse",
        "startup",
        json!({
            "bytes": meta.index_len,
            "entries": entries.len(),
        }),
    );
    if entries.is_empty() {
        return None;
    }

    write_disk_catalog_cache(&lib_catalog_cache_path(cache_dir), meta, &entries);

    let registry_entries: Vec<RegistryIndexDiskEntry> = entries
        .iter()
        .map(|e| RegistryIndexDiskEntry {
            name: e.item.name.clone(),
            provides_includes: e.provides_includes_lower.clone(),
        })
        .collect();
    let reg_disk = RegistryIndexDiskFile::new(meta.clone(), registry_entries);
    let _ = atomic_write_json(&registry_index_cache_path(cache_dir), &reg_disk);

    let reg_index = Arc::new(RegistryIndex::from_disk_entries(&reg_disk.entries));
    store_registry_index_in_mem(index_path, meta, Arc::clone(&reg_index));

    Some((entries, reg_index))
}

pub(super) fn find_library_index_path() -> Option<PathBuf> {
    resolve_arduino_data_dirs()
        .into_iter()
        .map(|root| root.join("library_index.json"))
        .find(|p| p.is_file())
}

pub(crate) fn load_catalog_entries_from_path(
    index_path: &Path,
    cache_dir: &Path,
) -> Vec<CatalogEntry> {
    let Some(meta) = LibraryIndexFileMeta::from_path(index_path) else {
        return Vec::new();
    };
    let _rebuild_guard = INDEX_REBUILD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let cache_path = lib_catalog_cache_path(cache_dir);
    let read_t0 = perf_trace::now();
    let cached = read_disk_catalog_cache(&cache_path, &meta);
    perf_trace::finish(
        read_t0,
        "catalog.disk_cache_read",
        "startup",
        json!({ "hit": cached.is_some(), "entries": cached.as_ref().map_or(0, Vec::len) }),
    );
    if let Some(entries) = cached {
        return entries;
    }

    rebuild_index_caches_locked(index_path, cache_dir, &meta)
        .map(|(entries, _)| entries)
        .unwrap_or_default()
}

pub(super) fn load_catalog_entries_from_library_index() -> Vec<CatalogEntry> {
    let Some(path) = find_library_index_path() else {
        return Vec::new();
    };
    let cache_dir = resolve_app_config_dir().join("cache");
    load_catalog_entries_from_path(&path, &cache_dir)
}
