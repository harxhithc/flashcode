// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_resolve::normalize_agent_sketch_path;
use super::misc_handlers::handle_compile_active_sketch_with_cancel;
use super::paths::{ensure_primary_ino_not_duplicated, is_allowed_workspace_file};
use super::{ApplyPatchArgs, MAX_READ_FILE_BYTES, MAX_WRITE_FILE_BYTES};
use crate::engine::paths::resolve_sandboxed_path;
use crate::engine::process::ProcessCancel;
use crate::state::AppState;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

pub(super) fn line_number_at_byte_offset(text: &str, byte_offset: usize) -> usize {
    text[..byte_offset.min(text.len())]
        .bytes()
        .filter(|&b| b == b'\n')
        .count()
        + 1
}

pub(super) fn describe_patch_mismatch(
    current_content: &str,
    old_text: &str,
    rel: &str,
    hunk_num: usize,
) -> String {
    let file_lines: Vec<&str> = current_content.lines().collect();
    let search_lines: Vec<&str> = old_text.lines().collect();
    if file_lines.is_empty() || search_lines.is_empty() {
        return format!(
            "Hunk #{} failed to match in '{}': search text not found (file has {} lines).",
            hunk_num,
            rel,
            file_lines.len()
        );
    }

    let anchor_tokens: Vec<String> = search_lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| l.to_ascii_lowercase())
        .collect();

    let mut best_line_idx = 0usize;
    let mut best_score = 0usize;
    let window = search_lines.len().min(file_lines.len()).max(1);
    for start in 0..=file_lines.len().saturating_sub(window) {
        let slice_lower: Vec<String> = file_lines[start..start + window]
            .iter()
            .map(|l| l.trim().to_ascii_lowercase())
            .collect();
        let mut score = 0usize;
        for anchor in &anchor_tokens {
            if slice_lower.iter().any(|fl| fl == anchor) {
                score += 4;
            } else if slice_lower
                .iter()
                .any(|fl| !fl.is_empty() && (fl.contains(anchor) || anchor.contains(fl)))
            {
                score += 2;
            }
        }
        if score > best_score {
            best_score = score;
            best_line_idx = start;
        }
    }

    let ctx_start = best_line_idx.saturating_sub(1);
    let ctx_end = (best_line_idx + window + 1).min(file_lines.len());
    let snippet: Vec<String> = (ctx_start..ctx_end)
        .map(|i| format!("{:>4} | {}", i + 1, file_lines[i]))
        .collect();
    let expected_preview = search_lines
        .iter()
        .take(3)
        .copied()
        .collect::<Vec<_>>()
        .join("\n");

    if best_score > 0 {
        format!(
            "Hunk #{} failed to match in '{}' (context mismatch).\nExpected:\n{}\nClosest context in '{}' (lines {}-{}):\n{}",
            hunk_num,
            rel,
            expected_preview,
            rel,
            ctx_start + 1,
            ctx_end,
            snippet.join("\n")
        )
    } else {
        format!(
            "Hunk #{} failed to match in '{}': search text not found. Read '{}' with read_file to inspect exact lines.",
            hunk_num, rel, rel
        )
    }
}

pub(in crate::engine::agent_tools) async fn handle_apply_patch_with_cancel(
    state: &AppState,
    sketch_dir: &str,
    fqbn: Option<&str>,
    app: Option<&AppHandle>,
    window_label: Option<&str>,
    args_val: serde_json::Value,
    cancel: ProcessCancel,
) -> Result<serde_json::Value, String> {
    let args: ApplyPatchArgs =
        serde_json::from_value(args_val).map_err(|e| format!("Invalid apply_patch args: {}", e))?;
    let root = PathBuf::from(sketch_dir);
    let dry_run = args.dry_run.unwrap_or(false);
    let auto_apply = !dry_run && args.auto_apply.unwrap_or(false);
    let verify_after = args.verify.unwrap_or(false);
    let summary = args.summary.clone();

    let patch_res = tokio::task::spawn_blocking(move || {
        let normalized_path = normalize_agent_sketch_path(&root, &args.path);
        let (_, target, rel) = resolve_sandboxed_path(&root, &normalized_path, false)?;
        if !is_allowed_workspace_file(&rel) {
            return Err(format!(
                "Access denied: '{}' is not an allowed sketch workspace file.",
                rel
            ));
        }
        ensure_primary_ino_not_duplicated(&root, &rel, &target)?;

        let mut hunks: Vec<(String, String)> = Vec::new();
        if let Some(patch_str) = args.patch.as_deref() {
            if !patch_str.trim().is_empty() {
                hunks.extend(parse_patch_hunks(patch_str)?);
            }
        }
        if let Some(edits) = args.edits {
            for edit in edits {
                hunks.push((edit.old_text, edit.new_text));
            }
        }
        if hunks.is_empty() {
            return Err(
                "apply_patch requires either non-empty 'patch' or non-empty 'edits'.".to_string(),
            );
        }

        let file_existed = target.exists();
        let mut current_content = if file_existed {
            let meta =
                fs::metadata(&target).map_err(|e| format!("Failed to stat '{}': {}", rel, e))?;
            if meta.len() > MAX_READ_FILE_BYTES {
                return Err(format!(
                    "File '{}' exceeds maximum allowed size of {} bytes.",
                    rel, MAX_READ_FILE_BYTES
                ));
            }
            fs::read_to_string(&target)
                .map_err(|e| format!("Failed to read existing '{}': {}", rel, e))?
        } else {
            String::new()
        };
        let original_content = current_content.clone();

        let hunks_applied = hunks.len();
        for (idx, (raw_old_text, new_text)) in hunks.into_iter().enumerate() {
            let old_text = if !file_existed && raw_old_text.trim().is_empty() {
                String::new()
            } else {
                raw_old_text
            };
            if old_text.is_empty() {
                if current_content.is_empty() {
                    current_content = new_text;
                } else {
                    return Err(format!(
                        "Hunk #{} has empty search text for non-empty file '{}'.",
                        idx + 1,
                        rel
                    ));
                }
            } else {
                let matches: Vec<(usize, &str)> =
                    current_content.match_indices(&old_text).collect();
                if matches.is_empty() {
                    return Err(describe_patch_mismatch(
                        &current_content,
                        &old_text,
                        &rel,
                        idx + 1,
                    ));
                }
                if matches.len() > 1 {
                    let lines: Vec<String> = matches
                        .iter()
                        .take(6)
                        .map(|(off, _)| line_number_at_byte_offset(&current_content, *off).to_string())
                        .collect();
                    return Err(format!(
                        "Hunk #{} is ambiguous in '{}': matched {} times (at line(s) {}). Include more surrounding context.",
                        idx + 1,
                        rel,
                        matches.len(),
                        lines.join(", ")
                    ));
                }
                let start = matches[0].0;
                let mut updated =
                    String::with_capacity(current_content.len() - old_text.len() + new_text.len());
                updated.push_str(&current_content[..start]);
                updated.push_str(&new_text);
                updated.push_str(&current_content[start + old_text.len()..]);
                current_content = updated;
            }
        }

        if current_content.len() as u64 > MAX_WRITE_FILE_BYTES {
            return Err(format!(
                "Patched content for '{}' exceeds maximum write size of {} bytes.",
                rel, MAX_WRITE_FILE_BYTES
            ));
        }

        let changed = !file_existed || current_content != original_content;
        let no_op = !changed;
        let actually_applied = auto_apply && changed;
        let actually_staged = !dry_run && !auto_apply && changed;

        if actually_applied {
            atomic_write_file(&target, &rel, &current_content)?;
        }

        Ok(serde_json::json!({
            "success": true,
            "path": rel,
            "isNewFile": !file_existed,
            "applied": actually_applied,
            "staged": actually_staged,
            "dryRun": dry_run,
            "noOp": no_op,
            "changed": changed,
            "hunksApplied": hunks_applied,
            "summary": summary,
            "originalContent": original_content,
            "newContent": current_content,
        }))
    })
    .await
    .map_err(|e| format!("apply_patch task failed: {}", e))??;

    let mut out = patch_res;
    let applied = out["applied"].as_bool().unwrap_or(false);
    if verify_after && applied && !dry_run {
        let verification = if fqbn.map(str::trim).is_some_and(|s| !s.is_empty()) {
            match handle_compile_active_sketch_with_cancel(
                state,
                sketch_dir,
                fqbn,
                app,
                window_label,
                cancel,
            )
            .await
            {
                Ok(compile_val) => {
                    let compile_ok = compile_val["success"].as_bool().unwrap_or(false);
                    let diag_val = if compile_ok {
                        serde_json::json!([])
                    } else {
                        let mem_key = window_label.unwrap_or("main");
                        state
                            .toolchain
                            .get_last_diagnostic_report(mem_key)
                            .map(|r| {
                                serde_json::json!(r
                                    .diagnostics
                                    .into_iter()
                                    .take(6)
                                    .collect::<Vec<_>>())
                            })
                            .unwrap_or_else(|| serde_json::json!([]))
                    };
                    serde_json::json!({
                        "compiled": true,
                        "success": compile_ok,
                        "diagnostics": diag_val,
                        "memorySummary": compile_val.get("memorySummary").cloned().unwrap_or(serde_json::Value::Null),
                    })
                }
                Err(err) => serde_json::json!({
                    "compiled": false,
                    "success": false,
                    "error": err,
                }),
            }
        } else {
            serde_json::json!({
                "compiled": false,
                "skippedReason": "No board FQBN selected.",
            })
        };
        if let Some(obj) = out.as_object_mut() {
            obj.insert("verification".to_string(), verification);
        }
    }

    Ok(out)
}

pub(super) fn parse_search_replace_blocks(
    normalized: &str,
) -> Result<Vec<(String, String)>, String> {
    enum State {
        Outside,
        InSearch(Vec<String>),
        InReplace(Vec<String>, Vec<String>),
    }

    let mut state = State::Outside;
    let mut hunks = Vec::new();

    for line in normalized.split('\n') {
        match state {
            State::Outside => {
                if line.trim() == "<<<<<<< SEARCH" {
                    state = State::InSearch(Vec::new());
                }
            }
            State::InSearch(ref mut search) => {
                if line.trim() == "=======" {
                    let captured = std::mem::take(search);
                    state = State::InReplace(captured, Vec::new());
                } else {
                    search.push(line.to_string());
                }
            }
            State::InReplace(ref mut search, ref mut replace) => {
                if line.trim() == ">>>>>>> REPLACE" {
                    let old_text = std::mem::take(search).join("\n");
                    let new_text = std::mem::take(replace).join("\n");
                    hunks.push((old_text, new_text));
                    state = State::Outside;
                } else {
                    replace.push(line.to_string());
                }
            }
        }
    }

    if !matches!(state, State::Outside) {
        return Err(
            "Malformed search/replace block: missing '=======' or '>>>>>>> REPLACE'.".to_string(),
        );
    }
    if hunks.is_empty() {
        return Err(
            "No valid <<<<<<< SEARCH ... >>>>>>> REPLACE blocks found in patch.".to_string(),
        );
    }
    Ok(hunks)
}

pub(super) fn parse_unified_diff_hunks(normalized: &str) -> Result<Vec<(String, String)>, String> {
    let mut hunks = Vec::new();
    let mut in_hunk = false;
    let mut old_lines: Vec<String> = Vec::new();
    let mut new_lines: Vec<String> = Vec::new();

    for line in normalized.split('\n') {
        if line.starts_with("@@ ") {
            if in_hunk {
                hunks.push((old_lines.join("\n"), new_lines.join("\n")));
                old_lines.clear();
                new_lines.clear();
            }
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        if line.starts_with("\\ No newline at end of file") {
            continue;
        }
        if let Some(rest) = line.strip_prefix(' ') {
            old_lines.push(rest.to_string());
            new_lines.push(rest.to_string());
        } else if let Some(rest) = line.strip_prefix('-') {
            old_lines.push(rest.to_string());
        } else if let Some(rest) = line.strip_prefix('+') {
            new_lines.push(rest.to_string());
        } else if line.is_empty() {
            // Trailing newline after the last hunk or blank context line.
            if old_lines.is_empty() && new_lines.is_empty() {
                continue;
            }
        } else {
            return Err(format!(
                "Malformed unified diff line inside hunk: '{}'",
                line
            ));
        }
    }

    if in_hunk {
        hunks.push((old_lines.join("\n"), new_lines.join("\n")));
    }
    if hunks.is_empty() {
        return Err("No valid unified diff @@ ... @@ hunks found in patch.".to_string());
    }
    Ok(hunks)
}

pub(super) fn parse_patch_hunks(patch: &str) -> Result<Vec<(String, String)>, String> {
    let normalized = patch.replace("\r\n", "\n");
    if normalized.contains("<<<<<<< SEARCH") {
        parse_search_replace_blocks(&normalized)
    } else if normalized.lines().any(|l| l.starts_with("@@ ")) {
        parse_unified_diff_hunks(&normalized)
    } else {
        Err(
            "Unrecognized patch format: expected <<<<<<< SEARCH ... >>>>>>> REPLACE blocks or unified diff @@ ... @@ hunks."
                .to_string(),
        )
    }
}

pub(super) fn atomic_write_file(target: &Path, rel: &str, content: &str) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Cannot determine parent directory for '{}'.", rel))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create parent dirs for '{}': {}", rel, e))?;

    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp_path = parent.join(format!(
        ".flashcode_patch_{}_{}.tmp",
        std::process::id(),
        unique
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write temp file for '{}': {}", rel, e));
    }
    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to commit patched file '{}': {}", rel, e));
    }
    Ok(())
}
