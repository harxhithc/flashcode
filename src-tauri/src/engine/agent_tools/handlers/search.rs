// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::{SearchFile, MAX_READ_FILE_BYTES, MAX_SNIPPET_CHARS, MAX_SYMBOL_SNIPPET_CHARS};
use std::fs;
use std::path::Path;

pub(super) fn wildcard_match(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let text: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let mut dp = vec![vec![false; text.len() + 1]; pattern.len() + 1];
    dp[0][0] = true;
    for i in 1..=pattern.len() {
        if pattern[i - 1] == '*' {
            dp[i][0] = dp[i - 1][0];
        }
    }
    for i in 1..=pattern.len() {
        for j in 1..=text.len() {
            dp[i][j] = match pattern[i - 1] {
                '*' => dp[i - 1][j] || dp[i][j - 1],
                '?' => dp[i - 1][j - 1],
                ch => dp[i - 1][j - 1] && ch == text[j - 1],
            };
        }
    }
    dp[pattern.len()][text.len()]
}

pub(super) fn file_matches_pattern(file: &SearchFile, pattern: &str) -> bool {
    let pattern = pattern.trim().replace('\\', "/").to_ascii_lowercase();
    if pattern.is_empty() {
        return false;
    }
    let name = Path::new(&file.rel_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let rel = file.rel_path.to_ascii_lowercase();
    if pattern.contains('*') || pattern.contains('?') {
        wildcard_match(&pattern, &name)
            || wildcard_match(&pattern, &rel)
            || wildcard_match(&format!("*{}", pattern), &rel)
    } else {
        name == pattern || name.contains(&pattern) || rel.contains(&pattern)
    }
}

pub(super) fn symbol_kind_matches(line: &str, kind: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let trimmed = lower.trim_start();
    match kind.trim().to_ascii_lowercase().as_str() {
        "class" | "struct" | "type" => {
            lower.contains("class ")
                || lower.contains("struct ")
                || lower.contains("enum ")
                || lower.contains("typedef ")
                || lower.contains("union ")
        }
        "function" | "method" => {
            !trimmed.starts_with("//")
                && !trimmed.starts_with('#')
                && lower.contains('(')
                && (lower.contains(';') || lower.contains('{') || lower.contains(')'))
        }
        "macro" => trimmed.starts_with("#define"),
        _ => true,
    }
}

pub(super) fn symbol_line_score(line: &str, scoped: bool) -> i32 {
    let lower = line.to_ascii_lowercase();
    let trimmed = lower.trim_start();
    let mut score = if scoped { 20 } else { 0 };
    if trimmed.starts_with("class ")
        || trimmed.starts_with("struct ")
        || trimmed.starts_with("enum ")
        || trimmed.starts_with("#define ")
    {
        score += 10;
    }
    if lower.contains('(') {
        score += 4;
    }
    if trimmed.ends_with(';') || trimmed.ends_with('{') {
        score += 1;
    }
    score
}

pub(super) fn file_match_json(file: &SearchFile, file_key: &str) -> serde_json::Value {
    let mut entry = serde_json::json!({
        file_key: file.rel_path,
        "absolutePath": file.abs_path.to_string_lossy(),
        "scope": if file.library.is_some() { "library" } else { "workspace" },
    });
    if let Some(library) = &file.library {
        entry["library"] = serde_json::json!(library);
        entry["libraryVersion"] =
            serde_json::json!(file.library_version.clone().unwrap_or_default());
    }
    entry
}

pub(super) fn search_symbols_in_files(
    files: &[SearchFile],
    query: &str,
    kind: Option<&str>,
    limit: usize,
) -> (Vec<serde_json::Value>, bool, usize) {
    let query = query.trim();
    let (class_name, member_name) = match query.split_once("::") {
        Some((class_name, member_name))
            if !class_name.trim().is_empty() && !member_name.trim().is_empty() =>
        {
            (
                Some(class_name.trim().to_ascii_lowercase()),
                member_name.trim().to_ascii_lowercase(),
            )
        }
        _ => (None, query.to_ascii_lowercase()),
    };
    let kind = kind.map(|k| k.trim().to_ascii_lowercase());

    let mut scoped_matches: Vec<(i32, serde_json::Value)> = Vec::new();
    let mut all_matches: Vec<(i32, serde_json::Value)> = Vec::new();
    let mut scanned_files = 0usize;

    for file in files {
        if scoped_matches.len() + all_matches.len() >= limit.saturating_mul(4).max(limit) {
            break;
        }
        if let Ok(meta) = fs::metadata(&file.abs_path) {
            if meta.len() > MAX_READ_FILE_BYTES {
                continue;
            }
        }
        let Ok(text) = fs::read_to_string(&file.abs_path) else {
            continue;
        };
        scanned_files += 1;

        let rel_lower = file.rel_path.to_ascii_lowercase();
        let text_lower = text.to_ascii_lowercase();
        let class_scoped = class_name.as_ref().is_some_and(|class_name| {
            rel_lower.contains(class_name)
                || text_lower.contains(&format!("class {}", class_name))
                || text_lower.contains(&format!("struct {}", class_name))
                || text_lower.contains(&format!("{}::", class_name))
        });

        for (idx, line) in text.lines().enumerate() {
            let lower_line = line.to_ascii_lowercase();
            if !lower_line.contains(&member_name) {
                continue;
            }
            if let Some(kind) = kind.as_deref() {
                if !symbol_kind_matches(line, kind) {
                    continue;
                }
            }
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("//") {
                continue;
            }
            let snippet: String = trimmed.chars().take(MAX_SYMBOL_SNIPPET_CHARS).collect();
            let mut entry = file_match_json(file, "file");
            entry["line"] = serde_json::json!(idx + 1);
            entry["snippet"] = serde_json::json!(snippet);
            entry["declaration"] = serde_json::json!(symbol_line_score(line, class_scoped) >= 4);
            let scored = (symbol_line_score(line, class_scoped), entry);
            if class_name.is_some() && class_scoped {
                scoped_matches.push(scored);
            } else {
                all_matches.push(scored);
            }
        }
    }

    let mut chosen = if !scoped_matches.is_empty() {
        scoped_matches
    } else {
        all_matches
    };
    let truncated = chosen.len() > limit;
    chosen.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| {
                a.1["absolutePath"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(b.1["absolutePath"].as_str().unwrap_or(""))
            })
            .then_with(|| a.1["line"].as_u64().cmp(&b.1["line"].as_u64()))
    });
    chosen.truncate(limit);
    (
        chosen.into_iter().map(|(_, entry)| entry).collect(),
        truncated,
        scanned_files,
    )
}

pub(super) fn search_text_files(
    files: &[SearchFile],
    query_lower: &str,
    limit: usize,
) -> (Vec<serde_json::Value>, bool, usize) {
    let mut matches = Vec::new();
    let mut scanned_files = 0usize;
    for file in files {
        if matches.len() >= limit {
            break;
        }
        if let Ok(meta) = fs::metadata(&file.abs_path) {
            if meta.len() > MAX_READ_FILE_BYTES {
                continue;
            }
        }
        let Ok(text) = fs::read_to_string(&file.abs_path) else {
            continue;
        };
        scanned_files += 1;
        for (idx, line) in text.lines().enumerate() {
            if line.to_ascii_lowercase().contains(query_lower) {
                let snippet: String = line.trim().chars().take(MAX_SNIPPET_CHARS).collect();
                let mut entry = file_match_json(file, "file");
                entry["line"] = serde_json::json!(idx + 1);
                entry["snippet"] = serde_json::json!(snippet);
                matches.push(entry);
                if matches.len() >= limit {
                    break;
                }
            }
        }
    }
    let truncated = matches.len() >= limit;
    (matches, truncated, scanned_files)
}
