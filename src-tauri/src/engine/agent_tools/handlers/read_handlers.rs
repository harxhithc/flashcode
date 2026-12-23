// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_index::{
    discover_libraries, files_for_scope, matching_libraries, resolve_library_record,
};
use super::library_resolve::{
    choose_main_header, collect_example_entries, library_all_files, library_header_candidates,
    normalize_agent_sketch_path, resolve_readonly_library_file,
};
use super::paths::collect_workspace_files;
use super::paths::{
    format_path_not_found, read_text_range, safe_join_library_path, suggest_path_candidates,
};
use super::search::{
    file_match_json, file_matches_pattern, search_symbols_in_files, search_text_files,
};
use super::{
    FindFilesArgs, FindSymbolArgs, LibraryInfoArgs, ListLibrariesArgs, ReadFileArgs,
    ReadLibraryHeaderArgs, SearchFile, SearchWorkspaceArgs, MAX_FIND_FILES, MAX_LIBRARY_HEADERS,
    MAX_SEARCH_MATCHES, MAX_SUGGESTIONS, MAX_SYMBOL_MATCHES,
};
use crate::engine::library_scan::{is_header_path, read_library_properties};
use crate::engine::paths::resolve_sandboxed_path;
use std::fs;
use std::path::{Path, PathBuf};

fn resolve_readable_target(root: &Path, requested: &str) -> Result<(PathBuf, String), String> {
    let normalized_path = normalize_agent_sketch_path(root, requested);
    match resolve_sandboxed_path(root, &normalized_path, true) {
        Ok((_, target, rel)) => Ok((target, rel)),
        Err(sandbox_err) => match resolve_readonly_library_file(requested) {
            Some((lib_target, lib_rel)) => Ok((lib_target, lib_rel)),
            None => {
                let candidates = suggest_path_candidates(root, requested, MAX_SUGGESTIONS);
                Err(format_path_not_found(requested, &sandbox_err, &candidates))
            }
        },
    }
}

pub(in crate::engine::agent_tools) async fn handle_read_file(
    sketch_dir: &str,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: ReadFileArgs =
        serde_json::from_value(args_val).map_err(|e| format!("Invalid read_file args: {}", e))?;
    let root = PathBuf::from(sketch_dir);
    tokio::task::spawn_blocking(move || {
        let (target, rel) = resolve_readable_target(&root, &args.path)?;
        read_text_range(&target, &rel, args.start_line, args.end_line)
    })
    .await
    .map_err(|e| format!("read_file task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_list_workspace_files(
    sketch_dir: &str,
) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(sketch_dir);
    tokio::task::spawn_blocking(move || {
        let canonical_root = fs::canonicalize(&root)
            .map_err(|e| format!("Invalid active sketch directory: {}", e))?;
        let mut items = Vec::new();
        collect_workspace_files(&canonical_root, &canonical_root, 0, &mut items);
        items.sort_by(|a, b| a.1.cmp(&b.1));
        let files: Vec<String> = items.into_iter().map(|(_, rel)| rel).collect();
        Ok(serde_json::json!({
            "sketchDir": canonical_root.to_string_lossy(),
            "files": files,
        }))
    })
    .await
    .map_err(|e| format!("list_workspace_files task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_search_workspace(
    sketch_dir: &str,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: SearchWorkspaceArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid search_workspace args: {}", e))?;
    let query = args.query.trim().to_string();
    if query.is_empty() {
        return Err("Search query cannot be empty.".to_string());
    }
    let root = PathBuf::from(sketch_dir);
    tokio::task::spawn_blocking(move || {
        let query_lower = query.to_ascii_lowercase();
        let (scope_used, files) = if let Some(ref target_path) = args.path {
            let trimmed = target_path.trim();
            if trimmed.is_empty() {
                ("workspace".to_string(), files_for_scope(&root, "workspace"))
            } else {
                let (abs_path, rel_path) = resolve_readable_target(&root, trimmed)?;
                (
                    "file".to_string(),
                    vec![SearchFile {
                        abs_path,
                        rel_path,
                        library: None,
                        library_version: None,
                    }],
                )
            }
        } else {
            let scope = match args
                .scope
                .as_deref()
                .unwrap_or("workspace")
                .trim()
                .to_ascii_lowercase()
                .as_str()
            {
                "libraries" => "libraries",
                "all" => "all",
                _ => "workspace",
            };
            (scope.to_string(), files_for_scope(&root, scope))
        };

        let (matches, truncated, scanned_files) =
            search_text_files(&files, &query_lower, MAX_SEARCH_MATCHES);

        Ok(serde_json::json!({
            "query": query,
            "scope": scope_used,
            "matches": matches,
            "truncated": truncated,
            "scannedFiles": scanned_files,
        }))
    })
    .await
    .map_err(|e| format!("search_workspace task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_find_files(
    sketch_dir: &str,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: FindFilesArgs =
        serde_json::from_value(args_val).map_err(|e| format!("Invalid find_files args: {}", e))?;
    let pattern = args.pattern.trim().to_string();
    if pattern.is_empty() {
        return Err("find_files pattern cannot be empty.".to_string());
    }
    let root = PathBuf::from(sketch_dir);
    let limit = args.limit.unwrap_or(20).clamp(1, MAX_FIND_FILES);
    tokio::task::spawn_blocking(move || {
        let scope = match args
            .scope
            .as_deref()
            .unwrap_or("all")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "workspace" => "workspace",
            "libraries" => "libraries",
            _ => "all",
        };
        let files = files_for_scope(&root, scope);
        let scanned_files = files.len();
        let mut matched: Vec<SearchFile> = files
            .into_iter()
            .filter(|file| file_matches_pattern(file, &pattern))
            .collect();
        matched.sort_by_key(|file| {
            let name = Path::new(&file.rel_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            (
                name != pattern.to_ascii_lowercase(),
                file.rel_path.len(),
                file.rel_path.to_ascii_lowercase(),
            )
        });
        let total = matched.len();
        let truncated = total > limit;
        matched.truncate(limit);

        let files_json: Vec<serde_json::Value> = matched
            .into_iter()
            .map(|file| {
                let mut entry = file_match_json(&file, "path");
                entry["name"] = serde_json::json!(Path::new(&file.rel_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(""));
                entry
            })
            .collect();

        Ok(serde_json::json!({
            "pattern": pattern,
            "scope": scope,
            "files": files_json,
            "count": total,
            "truncated": truncated,
            "scannedFiles": scanned_files,
        }))
    })
    .await
    .map_err(|e| format!("find_files task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_find_symbol(
    sketch_dir: &str,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: FindSymbolArgs =
        serde_json::from_value(args_val).map_err(|e| format!("Invalid find_symbol args: {}", e))?;
    let symbol = args.symbol.trim().to_string();
    if symbol.is_empty() {
        return Err("find_symbol symbol cannot be empty.".to_string());
    }
    let root = PathBuf::from(sketch_dir);
    let limit = args
        .limit
        .unwrap_or(MAX_SYMBOL_MATCHES)
        .clamp(1, MAX_SYMBOL_MATCHES);
    tokio::task::spawn_blocking(move || {
        let scope = match args
            .scope
            .as_deref()
            .unwrap_or("all")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "workspace" => "workspace",
            "libraries" => "libraries",
            _ => "all",
        };
        let files = files_for_scope(&root, scope);
        let total_files = files.len();
        let (matches, truncated, scanned_files) =
            search_symbols_in_files(&files, &symbol, args.kind.as_deref(), limit);
        Ok(serde_json::json!({
            "symbol": symbol,
            "scope": scope,
            "matches": matches,
            "truncated": truncated,
            "scannedFiles": scanned_files,
            "totalFiles": total_files,
        }))
    })
    .await
    .map_err(|e| format!("find_symbol task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_list_libraries(
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: ListLibrariesArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid list_libraries args: {}", e))?;
    let limit = args.limit.unwrap_or(50).clamp(1, 100);
    tokio::task::spawn_blocking(move || {
        let records = discover_libraries();
        let matched = matching_libraries(&records, args.query.as_deref().unwrap_or(""));
        let count = matched.len();
        let truncated = count > limit;
        let libraries: Vec<serde_json::Value> = matched
            .into_iter()
            .take(limit)
            .map(|record| {
                serde_json::json!({
                    "name": record.name,
                    "version": record.version,
                    "source": record.source,
                    "path": record.path.to_string_lossy(),
                })
            })
            .collect();
        Ok(serde_json::json!({
            "libraries": libraries,
            "count": count,
            "truncated": truncated,
        }))
    })
    .await
    .map_err(|e| format!("list_libraries task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_library_info(
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: LibraryInfoArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid library_info args: {}", e))?;
    let name = args.name.trim().to_string();
    if name.is_empty() {
        return Err("library_info name cannot be empty.".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let records = discover_libraries();
        let matched = matching_libraries(&records, &name);
        let Some(record) = matched.first() else {
            return Err(format!(
                "No installed library matched '{}'. Call list_libraries first or install the library.",
                name
            ));
        };
        let files = library_all_files(record);
        let mut headers: Vec<String> = files
            .iter()
            .filter(|(abs, _)| is_header_path(abs))
            .map(|(_, rel)| rel.clone())
            .collect();
        headers.sort_by_key(|rel| (rel.len(), rel.to_ascii_lowercase()));
        headers.truncate(MAX_LIBRARY_HEADERS);

        let examples = collect_example_entries(&record.path);
        let candidates: Vec<serde_json::Value> = matched
            .iter()
            .take(8)
            .map(|candidate| {
                serde_json::json!({
                    "name": candidate.name,
                    "version": candidate.version,
                    "source": candidate.source,
                    "path": candidate.path.to_string_lossy(),
                })
            })
            .collect();

        Ok(serde_json::json!({
            "name": record.name,
            "version": record.version,
            "source": record.source,
            "installDir": record.path.to_string_lossy(),
            "properties": read_library_properties(&record.path),
            "headers": headers,
            "examples": examples,
            "candidates": candidates,
        }))
    })
    .await
    .map_err(|e| format!("library_info task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_read_library_header(
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: ReadLibraryHeaderArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid read_library_header args: {}", e))?;
    let name = args.library.trim().to_string();
    if name.is_empty() {
        return Err("read_library_header library cannot be empty.".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let record =
            resolve_library_record(&name, &[], true, "Call list_libraries first.")?;

        let (target, rel) = match args.path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(requested) => match safe_join_library_path(&record.path, requested) {
                Ok(target) => (target, requested.replace('\\', "/")),
                Err(error) => {
                    let suggestions = library_header_candidates(&record, requested, 8);
                    let hint = if suggestions.is_empty() {
                        "Call library_info to list available headers.".to_string()
                    } else {
                        format!("Closest headers:\n- {}", suggestions.join("\n- "))
                    };
                    return Err(format!("{}\n{}", error, hint));
                }
            },
            None => {
                let files = library_all_files(&record);
                choose_main_header(&record, &files).ok_or_else(|| {
                    format!(
                        "Library '{}' has no readable header file. Call library_info to inspect it.",
                        record.name
                    )
                })?
            }
        };

        let mut value = read_text_range(&target, &rel, args.start_line, args.end_line)?;
        if let Some(obj) = value.as_object_mut() {
            obj.insert(
                "library".to_string(),
                serde_json::json!(record.name.clone()),
            );
            obj.insert(
                "libraryVersion".to_string(),
                serde_json::json!(record.version.clone()),
            );
            obj.insert(
                "librarySource".to_string(),
                serde_json::json!(record.source.clone()),
            );
            obj.insert(
                "installDir".to_string(),
                serde_json::json!(record.path.to_string_lossy().to_string()),
            );
        }
        Ok(value)
    })
    .await
    .map_err(|e| format!("read_library_header task failed: {}", e))?
}
