// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_api::load_library_cached_headers;
use super::{LibraryMigrationArgs, LibraryRecord, MAX_READ_FILE_BYTES};
use crate::engine::agent_context::{
    build_class_bases_map, class_hierarchy_chain, collect_class_members, contains_ident,
    extract_declaration_and_docs, extract_member_name_from_line, resolve_dependent_types_for_decls,
    score_member_similarity, CachedHeader,
};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

pub(super) struct KnownMigrationRule {
    pub(super) library_pattern: &'static str,
    pub(super) removed_symbol: &'static str,
    replacement_symbol: &'static str,
    reason: &'static str,
}

pub(super) const KNOWN_MIGRATION_RULES: &[KnownMigrationRule] = &[
    KnownMigrationRule {
        library_pattern: "radiolib",
        removed_symbol: "setPacketReceivedAction",
        replacement_symbol: "setIrqAction",
        reason: "RadioLib 8.x unified per-packet interrupt setters into generic setIrqAction/setDio1Action.",
    },
    KnownMigrationRule {
        library_pattern: "radiolib",
        removed_symbol: "setPacketSentAction",
        replacement_symbol: "setIrqAction",
        reason: "RadioLib 8.x unified per-packet interrupt setters into generic setIrqAction.",
    },
    KnownMigrationRule {
        library_pattern: "radiolib",
        removed_symbol: "clearPacketReceivedAction",
        replacement_symbol: "clearIrqAction",
        reason: "RadioLib 8.x replaced clearPacketReceivedAction with clearIrqAction.",
    },
    KnownMigrationRule {
        library_pattern: "radiolib",
        removed_symbol: "clearPacketSentAction",
        replacement_symbol: "clearIrqAction",
        reason: "RadioLib 8.x replaced clearPacketSentAction with clearIrqAction.",
    },
    KnownMigrationRule {
        library_pattern: "arduinojson",
        removed_symbol: "DynamicJsonDocument",
        replacement_symbol: "JsonDocument",
        reason: "ArduinoJson 7.x replaced DynamicJsonDocument/StaticJsonDocument with unified JsonDocument.",
    },
    KnownMigrationRule {
        library_pattern: "arduinojson",
        removed_symbol: "StaticJsonDocument",
        replacement_symbol: "JsonDocument",
        reason: "ArduinoJson 7.x replaced StaticJsonDocument with unified JsonDocument.",
    },
    KnownMigrationRule {
        library_pattern: "arduinojson",
        removed_symbol: "containsKey",
        replacement_symbol: "is",
        reason: "ArduinoJson 7.x deprecated containsKey(); check doc[\"key\"].is<T>() instead.",
    },
];

fn collect_release_note_excerpts(
    lib_root: &Path,
    installed_version: &str,
    from_version: Option<&str>,
    symbol_hint: Option<&str>,
) -> Vec<serde_json::Value> {
    let mut doc_paths = Vec::new();
    let mut dirs = vec![lib_root.to_path_buf()];
    for sub in ["docs", "extras"] {
        let sub_dir = lib_root.join(sub);
        if sub_dir.is_dir() {
            dirs.push(sub_dir);
        }
    }

    for dir in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let name_lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let is_doc = name_lower.contains("changelog")
                || name_lower.contains("changes")
                || name_lower.contains("history")
                || name_lower.contains("release")
                || name_lower.contains("migrat")
                || name_lower.contains("upgrad")
                || name_lower.starts_with("readme");
            if is_doc {
                if let Ok(rel) = p.strip_prefix(lib_root) {
                    let rel_str = rel.to_string_lossy().replace('\\', "/");
                    doc_paths.push((p, rel_str));
                }
            }
        }
    }
    doc_paths.sort_by(|a, b| a.1.cmp(&b.1));

    let major_ver = installed_version
        .split('.')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut excerpts = Vec::new();
    for (abs, rel) in doc_paths.into_iter().take(6) {
        let Ok(meta) = fs::metadata(&abs) else {
            continue;
        };
        if meta.len() > MAX_READ_FILE_BYTES {
            continue;
        }
        let Ok(content) = fs::read_to_string(&abs) else {
            continue;
        };
        let lines: Vec<&str> = content.lines().collect();
        let mut matched_lines = Vec::new();
        for (idx, line) in lines.iter().enumerate() {
            let lower = line.to_ascii_lowercase();
            let sym_match = symbol_hint.is_some_and(|s| lower.contains(&s.to_ascii_lowercase()));
            let ver_match = (!installed_version.is_empty()
                && lower.contains(&installed_version.to_ascii_lowercase()))
                || major_ver.is_some_and(|mv| {
                    lower.contains(&format!("v{}", mv)) || lower.contains(&format!("## {}", mv))
                })
                || from_version
                    .is_some_and(|fv| !fv.is_empty() && lower.contains(&fv.to_ascii_lowercase()));
            let change_kw = lower.contains("removed")
                || lower.contains("renamed")
                || lower.contains("replaced")
                || lower.contains("deprecated")
                || lower.contains("breaking")
                || lower.contains("migration");
            if sym_match
                || (ver_match && (change_kw || line.trim_start().starts_with('#')))
                || change_kw
            {
                let start = idx.saturating_sub(1);
                let end = (idx + 3).min(lines.len());
                matched_lines.push(format!(
                    "L{}-{}: {}",
                    start + 1,
                    end,
                    lines[start..end].join("\n")
                ));
                if matched_lines.len() >= 6 {
                    break;
                }
            }
        }
        if !matched_lines.is_empty() {
            excerpts.push(serde_json::json!({
                "file": rel,
                "snippets": matched_lines,
            }));
        }
    }
    excerpts
}

pub(super) struct LibraryMigrationHints {
    pub(super) replacements: Vec<serde_json::Value>,
    pub(super) api_changes: Vec<serde_json::Value>,
    pub(super) release_notes: Vec<serde_json::Value>,
}

pub(super) fn compute_library_migration_hints(
    record: &LibraryRecord,
    headers: &[CachedHeader],
    bases_map: &HashMap<String, Vec<String>>,
    class_name: Option<&str>,
    member_name: Option<&str>,
    from_version: Option<&str>,
) -> LibraryMigrationHints {
    let mut replacements: Vec<serde_json::Value> = Vec::new();
    let mut seen_replacements = HashSet::new();
    let mut api_changes: Vec<serde_json::Value> = Vec::new();

    // 1. Header-driven member similarity + inheritance lookup for removed/changed symbol
    if let Some(target_sym) = member_name {
        let mut candidate_members = if let Some(cls) = class_name {
            let chain = class_hierarchy_chain(cls, bases_map);
            collect_class_members(&chain, headers)
        } else {
            Vec::new()
        };

        if candidate_members.is_empty() {
            let mut seen_names = HashSet::new();
            for hdr in headers {
                let lines: Vec<&str> = hdr.content.lines().collect();
                for (idx, line) in lines.iter().enumerate() {
                    let trimmed = line.trim();
                    if trimmed.starts_with("//") || !trimmed.contains('(') {
                        continue;
                    }
                    if let Some(name) = extract_member_name_from_line(trimmed) {
                        if seen_names.insert(name.clone()) {
                            let (declaration, docs_excerpt) =
                                extract_declaration_and_docs(&lines, idx);
                            candidate_members.push(crate::engine::agent_context::ClassMemberDecl {
                                name,
                                header: hdr.rel_path.clone(),
                                line: idx + 1,
                                declaration,
                                docs_excerpt,
                            });
                        }
                    }
                }
            }
        }

        // Check if symbol still exists (e.g. signature changed, like SX1278::begin)
        let exact_matches: Vec<_> = candidate_members
            .iter()
            .filter(|m| m.name.eq_ignore_ascii_case(target_sym))
            .collect();
        if !exact_matches.is_empty() {
            let decls: Vec<(&str, Option<&str>)> = exact_matches
                .iter()
                .map(|m| (m.declaration.as_str(), Some(record.name.as_str())))
                .collect();
            let dep_types = resolve_dependent_types_for_decls(&decls, headers, 6);
            for m in exact_matches {
                api_changes.push(serde_json::json!({
                    "kind": "signature",
                    "class": class_name,
                    "symbol": m.name,
                    "signature": m.declaration,
                    "header": m.header,
                    "line": m.line,
                    "docs": m.docs_excerpt,
                    "dependentTypes": dep_types,
                }));
            }
        }

        let mut scored: Vec<(i32, &crate::engine::agent_context::ClassMemberDecl)> =
            candidate_members
                .iter()
                .filter_map(|cand| {
                    let score = score_member_similarity(
                        target_sym,
                        &cand.name,
                        cand.docs_excerpt.as_deref(),
                        None,
                    );
                    (score >= 40).then_some((score, cand))
                })
                .collect();
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(&b.1.name)));

        for (score, cand) in scored.into_iter().take(5) {
            let key = format!("{}->{}", target_sym, cand.name);
            if seen_replacements.insert(key) {
                replacements.push(serde_json::json!({
                    "removedSymbol": target_sym,
                    "className": class_name,
                    "replacement": cand.name,
                    "signature": cand.declaration,
                    "header": cand.header,
                    "line": cand.line,
                    "docs": cand.docs_excerpt,
                    "score": score,
                    "source": "installed_headers",
                }));
            }
        }
    }

    // 2. Known migration rules verified against installed headers
    let lib_lower = record.name.to_ascii_lowercase();
    for rule in KNOWN_MIGRATION_RULES {
        if !lib_lower.contains(rule.library_pattern) {
            continue;
        }
        if let Some(target_sym) = member_name {
            if !rule.removed_symbol.eq_ignore_ascii_case(target_sym) {
                continue;
            }
        }
        // Verify replacement exists in installed headers (or include if headers are empty)
        let mut found_loc: Option<(String, usize, String)> = None;
        for hdr in headers {
            let lines: Vec<&str> = hdr.content.lines().collect();
            for (idx, line) in lines.iter().enumerate() {
                if contains_ident(line, rule.replacement_symbol)
                    && (line.contains('(') || line.contains("class ") || line.contains("struct "))
                {
                    let (decl, _) = extract_declaration_and_docs(&lines, idx);
                    found_loc = Some((hdr.rel_path.clone(), idx + 1, decl));
                    break;
                }
            }
            if found_loc.is_some() {
                break;
            }
        }
        if headers.is_empty() || found_loc.is_some() {
            let key = format!("{}->{}", rule.removed_symbol, rule.replacement_symbol);
            if seen_replacements.insert(key) {
                replacements.push(serde_json::json!({
                    "removedSymbol": rule.removed_symbol,
                    "className": class_name,
                    "replacement": rule.replacement_symbol,
                    "signature": found_loc.as_ref().map(|(_, _, d)| d.clone()),
                    "header": found_loc.as_ref().map(|(h, _, _)| h.clone()),
                    "line": found_loc.as_ref().map(|(_, l, _)| *l),
                    "reason": rule.reason,
                    "source": if found_loc.is_some() { "migration_rule+installed_headers" } else { "migration_rule" },
                }));
            }
        }
    }

    let release_notes =
        collect_release_note_excerpts(&record.path, &record.version, from_version, member_name);

    LibraryMigrationHints {
        replacements,
        api_changes,
        release_notes,
    }
}

pub(crate) fn library_migration_with_roots(
    args_val: serde_json::Value,
    extra_roots: &[PathBuf],
    include_global_dirs: bool,
) -> Result<serde_json::Value, String> {
    let args: LibraryMigrationArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid library_migration args: {}", e))?;
    let lib_query = args.library.trim().to_string();
    if lib_query.is_empty() {
        return Err("library_migration library cannot be empty.".to_string());
    }

    let record = super::library_index::resolve_library_record(
        &lib_query,
        extra_roots,
        include_global_dirs,
        "Call list_libraries first.",
    )?;

    let headers = load_library_cached_headers(&record);
    let bases_map = build_class_bases_map(&headers);

    let (class_name, member_name) =
        super::library_api::split_class_member(args.symbol.as_deref(), args.class_name.as_deref());

    let hints = compute_library_migration_hints(
        &record,
        &headers,
        &bases_map,
        class_name.as_deref(),
        member_name.as_deref(),
        args.from_version.as_deref(),
    );

    Ok(serde_json::json!({
        "library": record.name,
        "installedVersion": record.version,
        "fromVersion": args.from_version,
        "symbol": args.symbol,
        "className": class_name,
        "replacements": hints.replacements,
        "apiChanges": hints.api_changes,
        "releaseNotes": hints.release_notes,
        "checkedHeaders": headers.len(),
    }))
}

pub(in crate::engine::agent_tools) async fn handle_library_migration(
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || library_migration_with_roots(args_val, &[], true))
        .await
        .map_err(|e| format!("library_migration task failed: {}", e))?
}
