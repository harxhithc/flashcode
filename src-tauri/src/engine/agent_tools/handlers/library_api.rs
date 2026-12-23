// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_index::resolve_library_record;
use super::migration::{compute_library_migration_hints, KNOWN_MIGRATION_RULES};
use super::{LibraryApiArgs, LibraryRecord, MAX_READ_FILE_BYTES};
use crate::engine::agent_context::{
    build_class_bases_map, class_hierarchy_chain, clean_cpp_class_name,
    extract_declaration_and_docs, extract_member_name_from_line, find_type_definition_in_header,
    parse_class_decl_header, populate_dependent_type_macros, resolve_dependent_types_for_decls,
    CachedHeader,
};
use crate::engine::library_scan::collect_headers_in_dir;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

pub(super) fn load_library_cached_headers(record: &LibraryRecord) -> Vec<CachedHeader> {
    let Ok(root) = fs::canonicalize(&record.path) else {
        return Vec::new();
    };
    let mut header_paths = Vec::new();
    collect_headers_in_dir(&root, &root, 0, &mut header_paths);
    header_paths.sort_by(|a, b| a.1.cmp(&b.1));

    let mut headers = Vec::new();
    for (abs_path, rel_path) in header_paths {
        if let Ok(meta) = fs::metadata(&abs_path) {
            if meta.len() > MAX_READ_FILE_BYTES {
                continue;
            }
        }
        if let Ok(content) = fs::read_to_string(&abs_path) {
            headers.push(CachedHeader {
                lib_name: record.name.clone(),
                lib_version: record.version.clone(),
                lib_dir: record.path.to_string_lossy().to_string(),
                rel_path,
                abs_path,
                content,
            });
        }
    }
    headers
}

pub(super) fn split_class_member(
    raw_symbol: Option<&str>,
    raw_class: Option<&str>,
) -> (Option<String>, Option<String>) {
    let (parsed_class, parsed_symbol) = match raw_symbol.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match raw.split_once("::") {
            Some((cls, mem)) => (
                Some(clean_cpp_class_name(cls)),
                Some(mem.trim().to_string()),
            ),
            None => (None, Some(raw.to_string())),
        },
        None => (None, None),
    };
    let class_filter = raw_class
        .map(clean_cpp_class_name)
        .filter(|s| !s.is_empty())
        .or(parsed_class);
    (class_filter, parsed_symbol)
}

pub(crate) fn library_api_with_roots(
    args_val: serde_json::Value,
    extra_roots: &[PathBuf],
    include_global_dirs: bool,
) -> Result<serde_json::Value, String> {
    let args: LibraryApiArgs =
        serde_json::from_value(args_val).map_err(|e| format!("Invalid library_api args: {}", e))?;
    let lib_query = args.library.trim().to_string();
    if lib_query.is_empty() {
        return Err("library_api library cannot be empty.".to_string());
    }

    let record = resolve_library_record(
        &lib_query,
        extra_roots,
        include_global_dirs,
        "Call list_libraries first.",
    )?;

    let headers = load_library_cached_headers(&record);
    let bases_map = build_class_bases_map(&headers);
    let (class_filter, symbol_filter) =
        split_class_member(args.symbol.as_deref(), args.class_name.as_deref());
    let include_dependent_types = args.include_dependent_types.unwrap_or(true);
    let limit = args.limit.unwrap_or(30).clamp(1, 60);

    let target_chain: Vec<String> = class_filter
        .as_deref()
        .map(|cls| class_hierarchy_chain(cls, &bases_map))
        .unwrap_or_default();

    let mut classes: Vec<serde_json::Value> = Vec::new();
    let mut seen_classes = HashSet::new();
    let mut methods: Vec<serde_json::Value> = Vec::new();
    let mut seen_method_keys = HashSet::new();

    for hdr in &headers {
        let lines: Vec<&str> = hdr.content.lines().collect();
        let mut current_class: Option<String> = None;
        let mut brace_depth: i32 = 0;
        let mut class_depth: Option<i32> = None;
        let mut is_public = true;

        for (idx, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if trimmed.starts_with("//") || trimmed.starts_with("/*") || trimmed.starts_with('*') {
                continue;
            }

            if let Some((cls_name, bases, is_struct)) = parse_class_decl_header(trimmed) {
                current_class = Some(cls_name.clone());
                is_public = is_struct;
                if trimmed.contains('{') {
                    class_depth = Some(brace_depth);
                }
                if seen_classes.insert(cls_name.clone()) {
                    let class_matches_filter = class_filter.as_deref().is_none_or(|cf| {
                        cls_name.eq_ignore_ascii_case(cf)
                            || target_chain.iter().any(|c| c == &cls_name)
                    });
                    if class_matches_filter {
                        classes.push(serde_json::json!({
                            "name": cls_name,
                            "kind": if is_struct { "struct" } else { "class" },
                            "bases": bases,
                            "header": hdr.rel_path,
                            "line": idx + 1,
                        }));
                    }
                }
            } else if trimmed == "public:" || trimmed.starts_with("public:") {
                is_public = true;
            } else if trimmed == "private:"
                || trimmed.starts_with("private:")
                || trimmed == "protected:"
                || trimmed.starts_with("protected:")
            {
                is_public = false;
            }

            let open_braces = trimmed.bytes().filter(|&b| b == b'{').count() as i32;
            let close_braces = trimmed.bytes().filter(|&b| b == b'}').count() as i32;

            let inside_class = class_depth.is_some_and(|cd| brace_depth == cd + 1);
            let class_matches = match (&class_filter, &current_class) {
                (Some(_), Some(cur)) => target_chain.iter().any(|c| c == cur),
                (Some(_), None) => false,
                (None, _) => true,
            };

            let allow_member = if inside_class {
                is_public && class_matches
            } else {
                class_filter.is_none()
                    && brace_depth == 0
                    && trimmed.contains('(')
                    && !trimmed.starts_with('#')
            };

            if allow_member {
                if let Some(mem_name) = extract_member_name_from_line(trimmed) {
                    let is_method_or_fn = trimmed.contains('(') || !inside_class;
                    let symbol_matches = symbol_filter.as_deref().is_none_or(|sf| {
                        mem_name.eq_ignore_ascii_case(sf)
                            || mem_name
                                .to_ascii_lowercase()
                                .contains(&sf.to_ascii_lowercase())
                    });
                    if is_method_or_fn && symbol_matches {
                        let (declaration, docs_excerpt) = extract_declaration_and_docs(&lines, idx);
                        let owner = current_class.clone();
                        let dedup_key = format!(
                            "{}::{}::{}",
                            owner.as_deref().unwrap_or(""),
                            mem_name,
                            declaration
                        );
                        if seen_method_keys.insert(dedup_key) {
                            methods.push(serde_json::json!({
                                "class": owner,
                                "symbol": mem_name,
                                "signature": declaration,
                                "docs": docs_excerpt,
                                "header": hdr.rel_path,
                                "line": idx + 1,
                            }));
                        }
                    }
                }
            }

            brace_depth += open_braces - close_braces;
            if let Some(cd) = class_depth {
                if brace_depth <= cd && close_braces > 0 {
                    current_class = None;
                    class_depth = None;
                    is_public = true;
                }
            }
        }
    }

    let total_methods = methods.len();
    let truncated = total_methods > limit;
    methods.truncate(limit);

    let mut dependent_types_json: Vec<serde_json::Value> = Vec::new();
    if include_dependent_types {
        let sigs: Vec<String> = methods
            .iter()
            .filter_map(|m| m["signature"].as_str().map(ToString::to_string))
            .collect();
        let decl_refs: Vec<(&str, Option<&str>)> = sigs
            .iter()
            .map(|s| (s.as_str(), Some(record.name.as_str())))
            .collect();
        let mut resolved_types = resolve_dependent_types_for_decls(&decl_refs, &headers, 8);

        if let Some(sf) = symbol_filter.as_deref() {
            if !resolved_types
                .iter()
                .any(|dt| dt.name.eq_ignore_ascii_case(sf))
            {
                for hdr in &headers {
                    if let Some(mut dt) = find_type_definition_in_header(hdr, sf) {
                        populate_dependent_type_macros(&mut dt, &headers);
                        resolved_types.push(dt);
                        break;
                    }
                }
            }
        }

        for dt in resolved_types {
            dependent_types_json.push(serde_json::to_value(dt).unwrap_or_default());
        }
    }

    let has_known_migration_match = symbol_filter.as_deref().is_some_and(|sf| {
        let lib_lower = record.name.to_ascii_lowercase();
        KNOWN_MIGRATION_RULES.iter().any(|rule| {
            lib_lower.contains(rule.library_pattern) && rule.removed_symbol.eq_ignore_ascii_case(sf)
        })
    });
    let should_attach_migration = args.include_migration.unwrap_or(false)
        || args
            .from_version
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        || (symbol_filter.is_some() && (methods.is_empty() || has_known_migration_match));

    let migration_hints = if should_attach_migration {
        let hints = compute_library_migration_hints(
            &record,
            &headers,
            &bases_map,
            class_filter.as_deref(),
            symbol_filter.as_deref(),
            args.from_version.as_deref(),
        );
        Some(hints)
    } else {
        None
    };

    let mut payload = serde_json::json!({
        "library": record.name,
        "version": record.version,
        "source": record.source,
        "installDir": record.path.to_string_lossy(),
        "classFilter": class_filter,
        "symbolFilter": symbol_filter,
        "classes": classes,
        "methods": methods,
        "dependentTypes": dependent_types_json,
        "totalMethods": total_methods,
        "truncated": truncated,
    });
    if let (Some(obj), Some(hints)) = (payload.as_object_mut(), migration_hints) {
        if !hints.replacements.is_empty() {
            obj.insert(
                "replacements".to_string(),
                serde_json::Value::Array(hints.replacements),
            );
        }
        if methods.is_empty() && !hints.api_changes.is_empty() {
            obj.insert(
                "apiChanges".to_string(),
                serde_json::Value::Array(hints.api_changes),
            );
        }
        if !hints.release_notes.is_empty() {
            obj.insert(
                "releaseNotes".to_string(),
                serde_json::to_value(hints.release_notes).unwrap_or_default(),
            );
        }
    }

    Ok(payload)
}

pub(in crate::engine::agent_tools) async fn handle_library_api(
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || library_api_with_roots(args_val, &[], true))
        .await
        .map_err(|e| format!("library_api task failed: {}", e))?
}
