// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_index::{collect_library_files, collect_workspace_search_files};
use super::{
    SearchFile, MAX_READ_CHARS_PER_CALL, MAX_READ_FILE_BYTES, MAX_READ_LINES_PER_CALL,
    MAX_WORKSPACE_DEPTH,
};
use crate::engine::paths::is_sketch_source_ext;
use std::fs;
use std::path::{Component, Path, PathBuf};

pub(super) fn suggest_path_candidates(
    sketch_dir: &Path,
    requested: &str,
    max: usize,
) -> Vec<SearchFile> {
    let requested = requested.trim().replace('\\', "/");
    let base_name = Path::new(&requested)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(requested.as_str())
        .to_ascii_lowercase();
    if base_name.is_empty() {
        return Vec::new();
    }

    let mut files = collect_workspace_search_files(sketch_dir);
    files.extend(collect_library_files());

    let mut candidates: Vec<(u8, SearchFile)> = files
        .into_iter()
        .filter_map(|file| {
            let name = Path::new(&file.rel_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let rel_lower = file.rel_path.to_ascii_lowercase();
            let score = if name == base_name {
                0
            } else if rel_lower.ends_with(&requested.to_ascii_lowercase()) {
                1
            } else if name.contains(&base_name) || rel_lower.contains(&base_name) {
                2
            } else {
                return None;
            };
            Some((
                score,
                SearchFile {
                    abs_path: file.abs_path,
                    rel_path: file.rel_path,
                    library: file.library,
                    library_version: file.library_version,
                },
            ))
        })
        .collect();

    candidates.sort_by_key(|(score, candidate)| {
        (
            *score,
            candidate.rel_path.len(),
            candidate.rel_path.to_ascii_lowercase(),
        )
    });
    candidates.truncate(max);
    candidates
        .into_iter()
        .map(|(_, candidate)| candidate)
        .collect()
}

pub(super) fn format_path_not_found(
    requested: &str,
    base_error: &str,
    candidates: &[SearchFile],
) -> String {
    let mut message = format!("Path not found '{}': {}\n", requested.trim(), base_error);
    if candidates.is_empty() {
        message.push_str(
            "\nNo close match was found. Use find_files with a filename or glob, or list_libraries, instead of guessing absolute paths.",
        );
        return message;
    }
    message.push_str("\nClosest matches:\n");
    for candidate in candidates {
        match (&candidate.library, &candidate.library_version) {
            (Some(library), Some(version)) if !version.is_empty() => {
                message.push_str(&format!(
                    "- {} (library: {} {})\n  Use read_library_header {{\"library\":\"{}\",\"path\":\"{}\"}}\n",
                    candidate.abs_path.to_string_lossy(),
                    library,
                    version,
                    library,
                    candidate.rel_path
                ));
            }
            (Some(library), _) => {
                message.push_str(&format!(
                    "- {} (library: {})\n  Use read_library_header {{\"library\":\"{}\",\"path\":\"{}\"}}\n",
                    candidate.abs_path.to_string_lossy(),
                    library,
                    library,
                    candidate.rel_path
                ));
            }
            _ => {
                message.push_str(&format!(
                    "- {} (workspace: {})\n  Use read_file {{\"path\":\"{}\"}}\n",
                    candidate.abs_path.to_string_lossy(),
                    candidate.rel_path,
                    candidate.rel_path
                ));
            }
        }
    }
    message.push_str("\nUse find_files or find_symbol instead of guessing absolute library paths.");
    message
}

pub(super) fn read_text_range(
    target: &Path,
    rel: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> Result<serde_json::Value, String> {
    let meta = fs::metadata(target).map_err(|e| format!("Failed to stat '{}': {}", rel, e))?;
    if meta.len() > MAX_READ_FILE_BYTES {
        return Err(format!(
            "File '{}' exceeds max readable size ({} bytes).",
            rel, MAX_READ_FILE_BYTES
        ));
    }
    let content =
        fs::read_to_string(target).map_err(|e| format!("Failed to read '{}': {}", rel, e))?;
    let all_lines: Vec<&str> = content.lines().collect();
    let total_lines = all_lines.len();
    let start = start_line.unwrap_or(1).max(1);
    let requested_end = end_line
        .unwrap_or_else(|| start.saturating_add(MAX_READ_LINES_PER_CALL - 1))
        .min(total_lines.max(1));

    let mut actual_end = start.saturating_sub(1);
    let mut out_lines: Vec<&str> = Vec::new();
    let mut char_count = 0usize;
    let mut truncated = requested_end < total_lines;

    if total_lines > 0 && start <= total_lines {
        for (idx, &line) in all_lines
            .iter()
            .enumerate()
            .take(requested_end.max(start))
            .skip(start - 1)
        {
            let added = line.len() + usize::from(!out_lines.is_empty());
            if !out_lines.is_empty() && char_count + added > MAX_READ_CHARS_PER_CALL {
                truncated = true;
                break;
            }
            if out_lines.is_empty() && line.len() > MAX_READ_CHARS_PER_CALL {
                let clipped: String = line.chars().take(MAX_READ_CHARS_PER_CALL).collect();
                return Ok(serde_json::json!({
                    "path": rel,
                    "totalLines": total_lines,
                    "startLine": start,
                    "endLine": start,
                    "truncated": true,
                    "nextStartLine": if start < total_lines { Some(start + 1) } else { None::<usize> },
                    "content": clipped,
                }));
            }
            out_lines.push(line);
            char_count += added;
            actual_end = idx + 1;
        }
    }

    let sliced = out_lines.join("\n");
    let next_start = if truncated && actual_end < total_lines {
        Some(actual_end + 1)
    } else {
        None
    };

    Ok(serde_json::json!({
        "path": rel,
        "totalLines": total_lines,
        "startLine": start,
        "endLine": actual_end.max(start.min(total_lines)),
        "truncated": truncated,
        "nextStartLine": next_start,
        "content": sliced,
    }))
}

pub(super) fn safe_join_library_path(library_dir: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().replace('\\', "/");
    if rel.is_empty() {
        return Err("Library file path cannot be empty.".to_string());
    }
    let raw = Path::new(&rel);
    if raw.is_absolute() || raw.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(
            "Access denied: library file paths must be relative and cannot contain '..'."
                .to_string(),
        );
    }
    let root =
        fs::canonicalize(library_dir).map_err(|e| format!("Invalid library directory: {}", e))?;
    let candidate = root.join(raw);
    let canon = fs::canonicalize(&candidate)
        .map_err(|e| format!("Library file not found '{}': {}", rel, e))?;
    if !canon.starts_with(&root) {
        return Err(format!(
            "Access denied: '{}' escapes the library directory.",
            rel
        ));
    }
    if !canon.is_file() {
        return Err(format!("Library path '{}' is not a file.", rel));
    }
    if !is_searchable_text_ext(&canon) {
        return Err(format!(
            "Library file '{}' has an unsupported extension. Only source/header/text files can be read.",
            rel
        ));
    }
    Ok(canon)
}

pub(super) fn is_allowed_workspace_file(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    if lower == "sketch.yaml" {
        return true;
    }
    Path::new(&lower)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(is_sketch_source_ext)
}

/// Guard against creating a second top-level `.ino` file in an Arduino sketch.
/// The primary sketch file already defines the sketch entrypoint; a stray
/// duplicate (e.g. `firmware.ino` alongside `main.ino`) causes duplicate symbol
/// errors and confuses the compiler about which file owns the sketch.
pub(super) fn ensure_primary_ino_not_duplicated(
    root: &Path,
    rel: &str,
    target: &Path,
) -> Result<(), String> {
    if target.exists() {
        return Ok(());
    }
    let rel_path = Path::new(rel);
    if rel_path.components().count() != 1 {
        return Ok(());
    }
    let is_ino = rel_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("ino"));
    if !is_ino {
        return Ok(());
    }
    let Ok(entries) = fs::read_dir(root) else {
        return Ok(());
    };
    let mut existing_ino: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let is_ino = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("ino"));
            if is_ino {
                Some(entry.file_name().to_string_lossy().to_string())
            } else {
                None
            }
        })
        .collect();
    existing_ino.sort();
    if let Some(primary) = existing_ino.first() {
        return Err(format!(
            "Cannot create new sketch file '{}': sketch already has primary file '{}'. Edit '{}' instead of creating a second top-level .ino file.",
            rel, primary, primary
        ));
    }
    Ok(())
}

pub(super) fn collect_workspace_files(
    root: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<(PathBuf, String)>,
) {
    if depth > MAX_WORKSPACE_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if file_name == "build"
                || file_name == ".git"
                || file_name == "node_modules"
                || file_name.starts_with('.')
            {
                continue;
            }
            collect_workspace_files(root, &path, depth + 1, out);
        } else if path.is_file() {
            if let Ok(canon) = fs::canonicalize(&path) {
                if !canon.starts_with(root) {
                    continue;
                }
                if let Ok(rel) = canon.strip_prefix(root) {
                    let rel_str = rel.to_string_lossy().replace('\\', "/");
                    if is_allowed_workspace_file(&rel_str) {
                        out.push((canon, rel_str));
                    }
                }
            }
        }
    }
}

pub(super) fn tail_lines(text: &str, max_lines: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= max_lines {
        return text.trim().to_string();
    }
    lines[lines.len() - max_lines..].join("\n")
}

pub(super) fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let truncated: String = text.chars().take(max_chars).collect();
    format!("{}...\n[truncated]", truncated)
}

pub(super) fn is_searchable_text_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "h" | "hpp"
                    | "hh"
                    | "hxx"
                    | "c"
                    | "cc"
                    | "cpp"
                    | "cxx"
                    | "ino"
                    | "txt"
                    | "md"
                    | "properties"
                    | "json"
                    | "yaml"
                    | "yml"
            )
        })
}
