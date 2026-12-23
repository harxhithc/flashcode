// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_index::resolve_library_record;
use super::{LibraryExamplesArgs, MAX_LIBRARY_EXAMPLES};
use crate::engine::agent_context::{collect_example_files, contains_ident};
use std::fs;
use std::path::PathBuf;

pub(crate) fn library_examples_with_roots(
    args_val: serde_json::Value,
    extra_roots: &[PathBuf],
    include_global_dirs: bool,
) -> Result<serde_json::Value, String> {
    let args: LibraryExamplesArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid library_examples args: {}", e))?;
    let lib_query = args.library.trim().to_string();
    if lib_query.is_empty() {
        return Err("library_examples library cannot be empty.".to_string());
    }
    let query = args.query.as_deref().unwrap_or("").trim().to_string();
    let limit = args.limit.unwrap_or(5).clamp(1, 20);

    let record = resolve_library_record(
        &lib_query,
        extra_roots,
        include_global_dirs,
        "Call list_libraries first.",
    )?;

    let example_files = collect_example_files(&record.path);
    let available_examples: Vec<String> = example_files
        .iter()
        .take(MAX_LIBRARY_EXAMPLES)
        .map(|(_, rel)| rel.clone())
        .collect();

    if example_files.is_empty() {
        return Ok(serde_json::json!({
            "library": record.name,
            "version": record.version,
            "query": query,
            "matches": [],
            "count": 0,
            "availableExamples": available_examples,
        }));
    }

    let terms: Vec<String> = query
        .split(|c: char| c.is_whitespace() || c == ',' || c == '|')
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .map(ToString::to_string)
        .collect();

    struct ScoredExampleMatch {
        score: usize,
        value: serde_json::Value,
    }
    let mut scored: Vec<ScoredExampleMatch> = Vec::new();

    for (abs_path, rel_path) in &example_files {
        let Ok(content) = fs::read_to_string(abs_path) else {
            continue;
        };
        let lines: Vec<&str> = content.lines().collect();
        if lines.is_empty() {
            continue;
        }

        if terms.is_empty() {
            let end = lines.len().min(20);
            scored.push(ScoredExampleMatch {
                score: 1,
                value: serde_json::json!({
                    "file": rel_path,
                    "startLine": 1,
                    "endLine": end,
                    "matchedSymbols": [],
                    "snippet": lines[..end].join("\n"),
                }),
            });
            continue;
        }

        let content_lower = content.to_ascii_lowercase();
        let mut matched_terms = Vec::new();
        let mut file_score = 0usize;
        for term in &terms {
            if contains_ident(&content, term) {
                file_score += 10;
                matched_terms.push(term.clone());
            } else if content_lower.contains(&term.to_ascii_lowercase()) {
                file_score += 4;
                matched_terms.push(term.clone());
            }
        }
        if file_score == 0 {
            continue;
        }

        let window = 14usize.min(lines.len());
        let mut best_start = 0usize;
        let mut best_win_score = 0usize;
        for start in 0..=lines.len().saturating_sub(window) {
            let joined = lines[start..start + window].join("\n");
            let joined_lower = joined.to_ascii_lowercase();
            let mut wscore = 0usize;
            for term in &terms {
                if contains_ident(&joined, term) {
                    wscore += 10;
                } else if joined_lower.contains(&term.to_ascii_lowercase()) {
                    wscore += 4;
                }
            }
            if wscore > best_win_score {
                best_win_score = wscore;
                best_start = start;
            }
        }

        let mut end = (best_start + window).min(lines.len());
        while best_start < end && lines[best_start].trim().is_empty() {
            best_start += 1;
        }
        while end > best_start && lines[end - 1].trim().is_empty() {
            end -= 1;
        }
        if best_start >= end {
            continue;
        }

        scored.push(ScoredExampleMatch {
            score: file_score * 10 + best_win_score,
            value: serde_json::json!({
                "file": rel_path,
                "startLine": best_start + 1,
                "endLine": end,
                "matchedSymbols": matched_terms,
                "snippet": lines[best_start..end].join("\n"),
            }),
        });
    }

    scored.sort_by(|a, b| {
        b.score.cmp(&a.score).then_with(|| {
            a.value["file"]
                .as_str()
                .unwrap_or("")
                .cmp(b.value["file"].as_str().unwrap_or(""))
        })
    });
    let total = scored.len();
    let matches: Vec<serde_json::Value> = scored.into_iter().take(limit).map(|m| m.value).collect();

    Ok(serde_json::json!({
        "library": record.name,
        "version": record.version,
        "query": query,
        "matches": matches,
        "count": total,
        "truncated": total > limit,
        "availableExamples": available_examples,
    }))
}

pub(in crate::engine::agent_tools) async fn handle_library_examples(
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || library_examples_with_roots(args_val, &[], true))
        .await
        .map_err(|e| format!("library_examples task failed: {}", e))?
}
