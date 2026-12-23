// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

#[cfg(test)]
use super::library_index::discover_libraries_with_roots;
use super::library_index::{collect_files_recursive, discover_libraries};
use super::paths::is_searchable_text_ext;
use super::paths::safe_join_library_path;
#[cfg(test)]
use super::paths::{format_path_not_found, read_text_range, suggest_path_candidates};
use super::{LibraryRecord, MAX_LIBRARY_EXAMPLES, MAX_SEARCH_FILES};
#[cfg(test)]
use super::{ReadFileArgs, MAX_SUGGESTIONS};
use crate::engine::dependencies::resolve_user_libraries_dirs;
use crate::engine::library_scan::is_header_path;
#[cfg(test)]
use crate::engine::paths::resolve_sandboxed_path;
use crate::engine::platform::resolve_arduino_data_dirs;
use std::fs;
use std::path::{Component, Path, PathBuf};

pub(super) fn library_all_files(record: &LibraryRecord) -> Vec<(PathBuf, String)> {
    let Ok(root) = fs::canonicalize(&record.path) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    collect_files_recursive(&root, &root, 0, MAX_SEARCH_FILES, &mut files);
    files
}

pub(super) fn collect_example_entries(library_dir: &Path) -> Vec<String> {
    let examples_dir = library_dir.join("examples");
    if !examples_dir.is_dir() {
        return Vec::new();
    }
    let mut entries = Vec::new();
    let mut stack = vec![(examples_dir, String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        if entries.len() >= MAX_LIBRARY_EXAMPLES {
            break;
        }
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{}/{}", prefix, name)
            };
            if path.is_dir() {
                stack.push((path, rel));
            } else if is_searchable_text_ext(&path) {
                entries.push(rel);
                if entries.len() >= MAX_LIBRARY_EXAMPLES {
                    break;
                }
            }
        }
    }
    entries.sort();
    entries.truncate(MAX_LIBRARY_EXAMPLES);
    entries
}

pub(super) fn choose_main_header(
    record: &LibraryRecord,
    files: &[(PathBuf, String)],
) -> Option<(PathBuf, String)> {
    let normalized_name = record.name.to_ascii_lowercase().replace([' ', '-'], "_");
    let mut headers: Vec<&(PathBuf, String)> = files
        .iter()
        .filter(|(_, rel)| is_header_path(Path::new(rel)))
        .collect();
    headers.sort_by_key(|(_, rel)| {
        let lower = rel.to_ascii_lowercase();
        let stem = Path::new(&lower)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let name_score = if stem == normalized_name || stem == record.name.to_ascii_lowercase() {
            0
        } else if stem.starts_with(&normalized_name) {
            1
        } else {
            2
        };
        let source_score = if lower.starts_with("src/") { 0 } else { 1 };
        (source_score, name_score, lower.len())
    });
    headers.first().map(|(abs, rel)| (abs.clone(), rel.clone()))
}

pub(super) fn library_header_candidates(
    record: &LibraryRecord,
    requested: &str,
    max: usize,
) -> Vec<String> {
    let base = Path::new(requested)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(requested)
        .to_ascii_lowercase();
    let mut raw = Vec::new();
    if let Ok(root) = fs::canonicalize(&record.path) {
        collect_files_recursive(&root, &root, 0, MAX_SEARCH_FILES, &mut raw);
    }
    let mut headers: Vec<String> = raw
        .into_iter()
        .filter(|(abs, rel)| is_header_path(abs) && rel.to_ascii_lowercase().contains(&base))
        .map(|(_, rel)| rel)
        .collect();
    headers.sort_by_key(|rel| (rel.len(), rel.to_ascii_lowercase()));
    headers.truncate(max);
    headers
}

pub(super) fn normalize_agent_sketch_path(sketch_dir: &Path, raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped_dot = trimmed.strip_prefix("./").unwrap_or(&trimmed);
    // Map staging paths like `/.../.cache/flashcode/staging/main/radio_manager.cpp` back to workspace filename
    if let Some(idx) = stripped_dot.find("/.cache/flashcode/staging/") {
        let after = &stripped_dot[idx + "/.cache/flashcode/staging/".len()..];
        if let Some((_, rel)) = after.split_once('/') {
            let candidate = sketch_dir.join(rel);
            if candidate.exists() {
                return rel.to_string();
            }
        }
    }
    stripped_dot.to_string()
}

pub(super) fn resolve_readonly_library_header(requested: &str) -> Option<(PathBuf, String)> {
    let raw = Path::new(requested.trim());
    if !raw.is_absolute() || raw.components().any(|c| matches!(c, Component::ParentDir)) {
        return None;
    }
    let ext = raw
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !matches!(ext.as_str(), "h" | "hpp" | "c" | "cpp" | "txt" | "md") {
        return None;
    }
    let canon = fs::canonicalize(raw).ok()?;
    let mut allowed_roots: Vec<PathBuf> = resolve_user_libraries_dirs();
    for data_dir in resolve_arduino_data_dirs() {
        allowed_roots.push(data_dir.join("libraries"));
        allowed_roots.push(data_dir.join("packages"));
    }
    for root in allowed_roots {
        if let Ok(canon_root) = fs::canonicalize(&root) {
            if canon.starts_with(&canon_root) {
                let rel = canon
                    .strip_prefix(&canon_root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| requested.trim().to_string());
                return Some((canon, rel));
            }
        }
    }
    None
}

pub(super) fn normalize_library_key(raw: &str) -> String {
    raw.trim().to_ascii_lowercase().replace([' ', '-', '_'], "")
}

pub(super) fn resolve_library_prefixed_path_with_records(
    requested: &str,
    records: &[LibraryRecord],
) -> Option<(PathBuf, String)> {
    let trimmed = requested.trim().replace('\\', "/");
    let stripped = trimmed
        .strip_prefix("./")
        .unwrap_or(&trimmed)
        .trim_start_matches('/');
    let without_libs = stripped.strip_prefix("libraries/").unwrap_or(stripped);
    if without_libs.is_empty()
        || Path::new(without_libs)
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return None;
    }
    let (lib_prefix, rest_rel) = without_libs.split_once('/')?;
    let lib_prefix = lib_prefix.trim();
    let rest_rel = rest_rel.trim().trim_start_matches('/');
    if lib_prefix.is_empty() || rest_rel.is_empty() {
        return None;
    }

    let prefix_lower = lib_prefix.to_ascii_lowercase();
    let prefix_norm = normalize_library_key(lib_prefix);
    let mut matched: Vec<(u8, &LibraryRecord)> = records
        .iter()
        .filter_map(|record| {
            let name_lower = record.name.to_ascii_lowercase();
            let dir_lower = record
                .path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let score = if name_lower == prefix_lower || dir_lower == prefix_lower {
                0
            } else if !prefix_norm.is_empty()
                && (normalize_library_key(&record.name) == prefix_norm
                    || normalize_library_key(&dir_lower) == prefix_norm)
            {
                1
            } else {
                return None;
            };
            Some((score, record))
        })
        .collect();
    matched.sort_by_key(|(score, r)| (*score, r.name.to_ascii_lowercase()));

    for (_, record) in matched {
        if let Ok(target) = safe_join_library_path(&record.path, rest_rel) {
            return Some((target, format!("{}/{}", record.name, rest_rel)));
        }
        if !rest_rel.starts_with("src/") {
            let src_rel = format!("src/{}", rest_rel);
            if let Ok(target) = safe_join_library_path(&record.path, &src_rel) {
                return Some((target, format!("{}/{}", record.name, src_rel)));
            }
        }
    }
    None
}

#[cfg(test)]
pub(super) fn resolve_readonly_library_file_with_records(
    requested: &str,
    records: &[LibraryRecord],
) -> Option<(PathBuf, String)> {
    resolve_readonly_library_header(requested)
        .or_else(|| resolve_library_prefixed_path_with_records(requested, records))
}

pub(super) fn resolve_readonly_library_file(requested: &str) -> Option<(PathBuf, String)> {
    resolve_readonly_library_header(requested).or_else(|| {
        let records = discover_libraries();
        resolve_library_prefixed_path_with_records(requested, &records)
    })
}

#[cfg(test)]
pub(in crate::engine::agent_tools) fn read_file_with_roots(
    sketch_dir: &Path,
    args_val: serde_json::Value,
    extra_library_roots: &[PathBuf],
    include_global_dirs: bool,
) -> Result<serde_json::Value, String> {
    let args: ReadFileArgs =
        serde_json::from_value(args_val).map_err(|e| format!("Invalid read_file args: {}", e))?;
    let normalized_path = normalize_agent_sketch_path(sketch_dir, &args.path);
    let (target, rel) = match resolve_sandboxed_path(sketch_dir, &normalized_path, true) {
        Ok((_, target, rel)) => (target, rel),
        Err(sandbox_err) => {
            let records = discover_libraries_with_roots(extra_library_roots, include_global_dirs);
            match resolve_readonly_library_file_with_records(&args.path, &records) {
                Some((lib_target, lib_rel)) => (lib_target, lib_rel),
                None => {
                    let candidates =
                        suggest_path_candidates(sketch_dir, &args.path, MAX_SUGGESTIONS);
                    return Err(format_path_not_found(&args.path, &sandbox_err, &candidates));
                }
            }
        }
    };
    read_text_range(&target, &rel, args.start_line, args.end_line)
}
