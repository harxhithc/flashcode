// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::paths::{collect_workspace_files, is_searchable_text_ext};
use super::{LibraryRecord, SearchFile, LIBRARY_INDEX_TTL, MAX_LIBRARY_DEPTH, MAX_SEARCH_FILES};
use crate::engine::dependencies::resolve_user_libraries_dirs;
use crate::engine::library_scan::read_library_properties;
use crate::engine::platform::resolve_arduino_data_dirs;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

pub(super) fn library_record_from_dir(path: &Path, source: &str) -> Option<LibraryRecord> {
    if !path.is_dir() {
        return None;
    }
    let has_marker = path.join("library.properties").is_file()
        || path.join("src").is_dir()
        || path.join("headers").is_dir();
    if !has_marker {
        return None;
    }
    let props = read_library_properties(path);
    let fallback_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or("Unnamed library")
        .to_string();
    let name = props
        .get("name")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or(fallback_name);
    let version = props
        .get("version")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    Some(LibraryRecord {
        name,
        version,
        path: path.to_path_buf(),
        source: source.to_string(),
    })
}

pub(super) fn collect_library_dirs(root: &Path, source: &str, out: &mut Vec<LibraryRecord>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if let Some(record) = library_record_from_dir(&path, source) {
            out.push(record);
        }
    }
}

pub(super) fn child_dirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            path.is_dir().then_some(path)
        })
        .collect()
}

pub(super) fn core_package_library_roots(data_dir: &Path) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for vendor in child_dirs(&data_dir.join("packages")) {
        for arch in child_dirs(&vendor.join("hardware")) {
            for version_dir in child_dirs(&arch) {
                let libraries = version_dir.join("libraries");
                if libraries.is_dir() {
                    roots.push(libraries);
                }
            }
        }
    }
    roots
}

pub(super) struct CachedLibraryIndex {
    built_at: Instant,
    records: Vec<LibraryRecord>,
    files: Vec<SearchFile>,
}

pub(super) static LIBRARY_INDEX_CACHE: OnceLock<Mutex<Option<CachedLibraryIndex>>> =
    OnceLock::new();

pub(super) fn invalidate_library_index_cache() {
    if let Some(lock) = LIBRARY_INDEX_CACHE.get() {
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

pub(super) fn get_or_refresh_library_index() -> (Vec<LibraryRecord>, Vec<SearchFile>) {
    let cache = LIBRARY_INDEX_CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.as_ref() {
            if entry.built_at.elapsed() < LIBRARY_INDEX_TTL {
                return (entry.records.clone(), entry.files.clone());
            }
        }
    }

    let records = discover_libraries_uncached();
    let files = collect_library_files_uncached(&records);
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(CachedLibraryIndex {
        built_at: Instant::now(),
        records: records.clone(),
        files: files.clone(),
    });
    (records, files)
}

pub(super) fn discover_libraries() -> Vec<LibraryRecord> {
    get_or_refresh_library_index().0
}

fn dedup_and_sort_libraries(records: &mut Vec<LibraryRecord>) {
    let mut seen = HashSet::new();
    records.retain(|record| {
        let key = fs::canonicalize(&record.path).unwrap_or_else(|_| record.path.clone());
        seen.insert(key)
    });
    records.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.version.cmp(&b.version))
    });
}

pub(super) fn resolve_library_record(
    query: &str,
    extra_roots: &[PathBuf],
    include_global_dirs: bool,
    empty_hint: &str,
) -> Result<LibraryRecord, String> {
    let records = discover_libraries_with_roots(extra_roots, include_global_dirs);
    matching_libraries(&records, query)
        .first()
        .map(|r| (*r).clone())
        .ok_or_else(|| format!("No installed library matched '{}'. {}", query, empty_hint))
}

pub(super) fn discover_libraries_with_roots(
    extra_roots: &[PathBuf],
    include_global_dirs: bool,
) -> Vec<LibraryRecord> {
    let mut records = Vec::new();
    for root in extra_roots {
        collect_library_dirs(root, "user", &mut records);
    }
    if include_global_dirs {
        records.extend(discover_libraries());
    }
    dedup_and_sort_libraries(&mut records);
    records
}

pub(super) fn discover_libraries_uncached() -> Vec<LibraryRecord> {
    let mut records = Vec::new();
    for root in resolve_user_libraries_dirs() {
        collect_library_dirs(&root, "user", &mut records);
    }
    for data_dir in resolve_arduino_data_dirs() {
        collect_library_dirs(&data_dir.join("libraries"), "builtin", &mut records);
        for root in core_package_library_roots(&data_dir) {
            collect_library_dirs(&root, "core", &mut records);
        }
    }
    dedup_and_sort_libraries(&mut records);
    records
}

pub(super) fn matching_libraries<'a>(
    records: &'a [LibraryRecord],
    query: &str,
) -> Vec<&'a LibraryRecord> {
    let query = query.trim().to_ascii_lowercase();
    if query.is_empty() {
        return records.iter().collect();
    }
    let mut matches: Vec<(u8, &LibraryRecord)> = records
        .iter()
        .filter_map(|record| {
            let name = record.name.to_ascii_lowercase();
            let path = record.path.to_string_lossy().to_ascii_lowercase();
            let score = if name == query {
                0
            } else if name.starts_with(&query) {
                1
            } else if name.contains(&query) {
                2
            } else if path.contains(&query) {
                3
            } else {
                return None;
            };
            Some((score, record))
        })
        .collect();
    matches.sort_by_key(|(score, record)| (*score, record.name.to_ascii_lowercase()));
    matches.into_iter().map(|(_, record)| record).collect()
}

pub(super) fn collect_files_recursive(
    root: &Path,
    current: &Path,
    depth: usize,
    max_files: usize,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth > MAX_LIBRARY_DEPTH || out.len() >= max_files {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= max_files {
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if matches!(
                name.as_str(),
                ".git" | "build" | "node_modules" | "examples" | "extras" | "test" | "tests"
            ) {
                continue;
            }
            collect_files_recursive(root, &path, depth + 1, max_files, out);
        } else if path.is_file() && is_searchable_text_ext(&path) {
            if let Ok(canon) = fs::canonicalize(&path) {
                if !canon.starts_with(root) {
                    continue;
                }
                if let Ok(rel) = canon.strip_prefix(root) {
                    let rel = rel.to_string_lossy().replace('\\', "/");
                    out.push((canon, rel));
                }
            }
        }
    }
}

pub(super) fn collect_library_files() -> Vec<SearchFile> {
    get_or_refresh_library_index().1
}

pub(super) fn collect_library_files_uncached(records: &[LibraryRecord]) -> Vec<SearchFile> {
    let mut files = Vec::new();
    for record in records {
        if files.len() >= MAX_SEARCH_FILES {
            break;
        }
        let Ok(root) = fs::canonicalize(&record.path) else {
            continue;
        };
        let mut raw = Vec::new();
        collect_files_recursive(
            &root,
            &root,
            0,
            MAX_SEARCH_FILES.saturating_sub(files.len()),
            &mut raw,
        );
        for (abs_path, rel_path) in raw {
            files.push(SearchFile {
                abs_path,
                rel_path,
                library: Some(record.name.clone()),
                library_version: Some(record.version.clone()),
            });
        }
    }
    files
}

pub(super) fn collect_workspace_search_files(sketch_dir: &Path) -> Vec<SearchFile> {
    let Ok(root) = fs::canonicalize(sketch_dir) else {
        return Vec::new();
    };
    let mut raw = Vec::new();
    collect_workspace_files(&root, &root, 0, &mut raw);
    raw.into_iter()
        .map(|(abs_path, rel_path)| SearchFile {
            abs_path,
            rel_path,
            library: None,
            library_version: None,
        })
        .collect()
}

pub(super) fn files_for_scope(sketch_dir: &Path, scope: &str) -> Vec<SearchFile> {
    let mut files = Vec::new();
    let scope = scope.trim().to_ascii_lowercase();
    if scope != "libraries" {
        files.extend(collect_workspace_search_files(sketch_dir));
    }
    if (scope == "libraries" || scope == "all") && files.len() < MAX_SEARCH_FILES {
        files.extend(collect_library_files());
    }
    files.truncate(MAX_SEARCH_FILES);
    files
}
