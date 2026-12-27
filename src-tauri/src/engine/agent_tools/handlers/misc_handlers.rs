// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::library_index::invalidate_library_index_cache;
use super::library_resolve::normalize_agent_sketch_path;
use super::patch::atomic_write_file;
use super::paths::{
    ensure_primary_ino_not_duplicated, is_allowed_workspace_file, tail_lines, truncate_chars,
};
use super::{
    CompileToolOutput, ProposeFileEditArgs, QueryAttachmentChunksArgs, ReadSerialSnapshotArgs,
    SearchInstallLibraryArgs, SetTargetBoardArgs, MAX_ATTACHMENT_TOOL_CHUNKS, MAX_STDERR_CHARS,
    MAX_STDOUT_TAIL_LINES,
};
use crate::engine::http::load_policy_async;
use crate::engine::library_manager;
use crate::engine::paths::resolve_sandboxed_path;
use crate::engine::process::ProcessCancel;
use crate::engine::toolchain::{
    bootstrap,
    install_queue::{self, CoreQueueStatus},
    BoardInfo, ToolchainEngine,
};
use crate::state::AppState;
use serde::Deserialize;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use tauri::AppHandle;

pub(in crate::engine::agent_tools) async fn handle_propose_file_edit(
    sketch_dir: &str,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: ProposeFileEditArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid propose_file_edit args: {}", e))?;
    let root = PathBuf::from(sketch_dir);
    tokio::task::spawn_blocking(move || {
        let normalized_path = normalize_agent_sketch_path(&root, &args.path);
        let (_, target, rel) = resolve_sandboxed_path(&root, &normalized_path, false)?;
        if !is_allowed_workspace_file(&rel) {
            return Err(format!(
                "Access denied: '{}' is not an allowed sketch workspace file.",
                rel
            ));
        }
        ensure_primary_ino_not_duplicated(&root, &rel, &target)?;
        let is_new_file = !target.exists();
        let original_content = if is_new_file {
            String::new()
        } else {
            fs::read_to_string(&target)
                .map_err(|e| format!("Failed to read existing '{}': {}", rel, e))?
        };

        let changed = is_new_file || args.new_content != original_content;
        let no_op = !changed;
        let auto_apply = args.auto_apply.unwrap_or(false) && changed;
        let staged = !args.auto_apply.unwrap_or(false) && changed;
        if auto_apply {
            atomic_write_file(&target, &rel, &args.new_content)?;
        }

        Ok(serde_json::json!({
            "path": rel,
            "summary": args.summary,
            "isNewFile": is_new_file,
            "applied": auto_apply,
            "staged": staged,
            "noOp": no_op,
            "changed": changed,
            "originalContent": original_content,
            "newContent": args.new_content,
        }))
    })
    .await
    .map_err(|e| format!("propose_file_edit task failed: {}", e))?
}

pub(in crate::engine::agent_tools) async fn handle_compile_active_sketch_with_cancel(
    state: &AppState,
    sketch_dir: &str,
    fqbn: Option<&str>,
    app: Option<&AppHandle>,
    window_label: Option<&str>,
    cancel: ProcessCancel,
) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(sketch_dir);
    let canonical_root = tokio::task::spawn_blocking(move || fs::canonicalize(&root))
        .await
        .map_err(|e| format!("Invalid active sketch directory: {}", e))?
        .map_err(|e| format!("Invalid active sketch directory: {}", e))?;

    let target_fqbn = fqbn
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "No board FQBN selected. Select a target board before compiling.".to_string()
        })?;

    let fqbn_parts: Vec<&str> = target_fqbn.split(':').collect();
    if fqbn_parts.len() >= 2 && !fqbn_parts[0].is_empty() && !fqbn_parts[1].is_empty() {
        let platform_id = format!("{}:{}", fqbn_parts[0], fqbn_parts[1]);
        if let Ok(installed) = bootstrap::get_installed_core_ids_cached(&state.toolchain).await {
            if !installed.iter().any(|id| id == &platform_id) {
                let message = if load_policy_async().await.air_gapped_mode {
                    format!(
                        "Skipped verify: board core '{}' is not installed and Air-Gapped Mode blocks online downloads. Do not retry compiling or rewrite the sketch.",
                        platform_id
                    )
                } else {
                    match install_queue::enqueue_background_if_missing(
                        std::sync::Arc::clone(&state.toolchain),
                        platform_id.clone(),
                        Some(target_fqbn.to_string()),
                        app.cloned(),
                    )
                    .await
                    {
                        CoreQueueStatus::Started => format!(
                            "Skipped verify: board core '{}' is not installed yet. Started downloading it in Downloads Manager. Do not retry compiling or rewrite the sketch; inform the user to click Verify once it finishes.",
                            platform_id
                        ),
                        CoreQueueStatus::AlreadyActive => format!(
                            "Skipped verify: board core '{}' is currently downloading in Downloads Manager. Do not retry compiling or rewrite the sketch; inform the user to click Verify once it finishes.",
                            platform_id
                        ),
                        CoreQueueStatus::Paused => format!(
                            "Skipped verify: board core '{}' is paused in Downloads Manager. Do not retry compiling or rewrite the sketch; inform the user to resume it there and click Verify once it finishes.",
                            platform_id
                        ),
                    }
                };
                return serde_json::to_value(CompileToolOutput {
                    success: false,
                    stdout_tail: String::new(),
                    stderr: message,
                    memory_summary: None,
                })
                .map_err(|e| e.to_string());
            }
        }
    }

    // Serialize agent-driven builds with UI builds so the normalized sketch
    // view and the shared build directory are never touched concurrently.
    let _build_guard = state.toolchain.build_lock.lock().await;

    let engine = state.toolchain.engine();
    let (build, _layout, pending_save) = engine
        .compile_with_cancel_and_layout(
            &canonical_root,
            target_fqbn,
            app,
            window_label,
            "agent-verify",
            cancel,
            Some(&canonical_root),
            Some(std::sync::Arc::clone(&state.toolchain)),
            bootstrap::CoreProvisionMode::InstallAndWait,
        )
        .await?;
    if let Some(save) = pending_save {
        tokio::task::spawn_blocking(save);
    }
    let mem_key = window_label.unwrap_or("main");
    let combined_logs = format!("{}\n{}", build.stdout, build.stderr);
    let diag_report = crate::engine::diagnostics::parse_compiler_diagnostics(
        &combined_logs,
        Some(&canonical_root),
        build.success,
    );
    state
        .toolchain
        .record_last_diagnostic_report(mem_key, diag_report);

    let memory_summary = if build.success {
        state.toolchain.get_last_memory_report(mem_key)
    } else {
        None
    };
    let payload = CompileToolOutput {
        success: build.success,
        stdout_tail: tail_lines(&build.stdout, MAX_STDOUT_TAIL_LINES),
        stderr: truncate_chars(&build.stderr, MAX_STDERR_CHARS),
        memory_summary,
    };
    serde_json::to_value(payload).map_err(|e| e.to_string())
}

pub(in crate::engine::agent_tools) async fn handle_search_and_install_library(
    state: &AppState,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: SearchInstallLibraryArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid search_and_install_library args: {}", e))?;
    let lib_name = args.library_name.trim();
    if lib_name.is_empty() {
        return Err("Library name cannot be empty.".to_string());
    }

    if args.confirmed.unwrap_or(false) {
        let res =
            library_manager::install_library(&state.libraries, lib_name.to_string(), None).await;
        if res.success {
            invalidate_library_index_cache();
        }
        let resolved_name = res.target.clone().unwrap_or_else(|| lib_name.to_string());
        Ok(serde_json::json!({
            "status": if res.success { "installed" } else { "failed" },
            "requiresApproval": false,
            "libraryName": resolved_name,
            "success": res.success,
            "stdout": res.stdout,
            "stderr": res.stderr,
        }))
    } else {
        let search = library_manager::search_libraries(
            &state.libraries,
            lib_name.to_string(),
            String::new(),
            false,
            false,
            0,
            5,
        )
        .await;
        let matches: Vec<serde_json::Value> = search
            .libraries
            .into_iter()
            .map(|l| {
                serde_json::json!({
                    "name": l.name,
                    "author": l.author,
                    "latestVersion": l.latest_version,
                    "isInstalled": l.is_installed,
                    "sentence": l.sentence,
                })
            })
            .collect();
        Ok(serde_json::json!({
            "status": "approval_required",
            "requiresApproval": true,
            "libraryName": lib_name,
            "matches": matches,
        }))
    }
}

pub(in crate::engine::agent_tools) async fn handle_query_attachment_chunks(
    state: &AppState,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: QueryAttachmentChunksArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid query_attachment_chunks args: {}", e))?;
    let query = args.query.trim().to_string();
    if query.is_empty() {
        return Err("Attachment search query cannot be empty.".to_string());
    }
    let top_k = args
        .top_k
        .unwrap_or(MAX_ATTACHMENT_TOOL_CHUNKS)
        .clamp(1, MAX_ATTACHMENT_TOOL_CHUNKS);

    let store = std::sync::Arc::clone(&state.attachments);
    let chunks =
        tokio::task::spawn_blocking(move || store.query_chunks(args.attachment_id, query, top_k))
            .await
            .map_err(|e| format!("query_attachment_chunks task failed: {}", e))?;

    let excerpts: Vec<serde_json::Value> = chunks
        .iter()
        .map(|chunk| {
            serde_json::json!({
                "attachmentId": chunk.attachment_id,
                "source": chunk.file_name,
                "page": chunk.page,
                "chunkIndex": chunk.chunk_index,
                "text": chunk.text,
            })
        })
        .collect();
    let formatted: Vec<String> = chunks
        .iter()
        .map(|chunk| match chunk.page {
            Some(page) => format!(
                "[Source: {}, Page {}]\n{}",
                chunk.file_name, page, chunk.text
            ),
            None => format!("[Source: {}]\n{}", chunk.file_name, chunk.text),
        })
        .collect();

    Ok(serde_json::json!({
        "count": excerpts.len(),
        "excerpts": excerpts,
        "formatted": formatted.join("\n\n"),
        "maxExcerpts": MAX_ATTACHMENT_TOOL_CHUNKS,
    }))
}

pub(in crate::engine::agent_tools) async fn handle_read_serial_snapshot(
    state: &AppState,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: ReadSerialSnapshotArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid read_serial_snapshot args: {}", e))?;
    let requested = args.lines.unwrap_or(50).clamp(1, 100);
    let lines = state.serial.read_snapshot(requested);
    let count = lines.len();
    Ok(serde_json::json!({
        "lines": lines,
        "count": count,
        "maxLines": 100,
    }))
}

#[derive(Debug, Deserialize)]
struct GetCompileDiagnosticsArgs {
    #[serde(default)]
    raw_logs: Option<String>,
    #[serde(default)]
    max_diagnostics: Option<usize>,
}

pub(in crate::engine::agent_tools) async fn handle_get_compile_diagnostics(
    state: &AppState,
    sketch_dir: &str,
    window_label: Option<&str>,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: GetCompileDiagnosticsArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid get_compile_diagnostics args: {}", e))?;
    let max_diags = args.max_diagnostics.unwrap_or(10).clamp(1, 30);

    let mut report = if let Some(raw) = args
        .raw_logs
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let root = PathBuf::from(sketch_dir);
        let raw_owned = raw.to_string();
        tokio::task::spawn_blocking(move || {
            crate::engine::diagnostics::parse_compiler_diagnostics(&raw_owned, Some(&root), false)
        })
        .await
        .map_err(|e| format!("get_compile_diagnostics task failed: {}", e))?
    } else {
        let key = window_label.unwrap_or("main");
        let root = PathBuf::from(sketch_dir);
        state
            .toolchain
            .get_compile_state(&root)
            .map(|snapshot| snapshot.report)
            .or_else(|| state.toolchain.get_last_diagnostic_report(key))
            .ok_or_else(|| {
                "No cached compiler diagnostics found for this workspace. Run a compile first or pass raw_logs.".to_string()
            })?
    };

    if report.diagnostics.len() > max_diags {
        report.diagnostics.truncate(max_diags);
    }
    for diag in &mut report.diagnostics {
        if !diag.context_lines.is_empty() {
            diag.source_line = None;
        }
    }
    let mut seen_chains = HashSet::new();
    report
        .include_chains
        .retain(|c| seen_chains.insert(c.trim().to_string()));
    report.include_chains.truncate(5);

    serde_json::to_value(report).map_err(|e| e.to_string())
}

fn base_fqbn_lower(fqbn: &str) -> String {
    fqbn.trim()
        .split(':')
        .take(3)
        .collect::<Vec<_>>()
        .join(":")
        .to_ascii_lowercase()
}

fn board_variant_token(raw: &str) -> Option<&'static str> {
    let norm = raw.to_ascii_lowercase().replace([' ', '_', '-'], "");
    for (needle, token) in [
        ("esp32cam", "esp32cam"),
        ("aithinker", "esp32cam"),
        ("esp32s3", "esp32s3"),
        ("esp32s2", "esp32s2"),
        ("esp32c6", "esp32c6"),
        ("esp32c3", "esp32c3"),
        ("esp32h2", "esp32h2"),
        ("esp32c2", "esp32c2"),
        ("rpipicow", "rpipicow"),
        ("picow", "rpipicow"),
        ("rpipico", "rpipico"),
        ("nodemcuv2", "nodemcuv2"),
        ("nodemcu", "nodemcuv2"),
        ("d1mini", "d1mini"),
        ("mega", "mega"),
        ("nano", "nano"),
        ("leonardo", "leonardo"),
        ("micro", "micro"),
    ] {
        if norm.contains(needle) {
            return Some(token);
        }
    }
    None
}

pub(crate) fn resolve_target_board_from_list(
    boards: &[BoardInfo],
    hint: &str,
    previous_fqbn: Option<&str>,
    reason: Option<&str>,
) -> serde_json::Value {
    let clean_hint = hint.trim();
    let hint_lower = clean_hint.to_ascii_lowercase();
    let hint_base = base_fqbn_lower(clean_hint);
    let hint_has_triple = hint_base.split(':').count() == 3;
    let norm = |s: &str| s.to_ascii_lowercase().replace([' ', '_', '-'], "");

    let matched = boards
        .iter()
        .find(|b| b.fqbn.to_ascii_lowercase() == hint_lower)
        .or_else(|| {
            hint_has_triple
                .then(|| {
                    boards
                        .iter()
                        .find(|b| base_fqbn_lower(&b.fqbn) == hint_base)
                })
                .flatten()
        })
        .or_else(|| {
            boards
                .iter()
                .find(|b| b.name.trim().to_ascii_lowercase() == hint_lower)
        })
        .or_else(|| {
            if let Some(variant) = board_variant_token(clean_hint) {
                boards
                    .iter()
                    .find(|b| norm(&b.fqbn).contains(variant))
                    .or_else(|| boards.iter().find(|b| norm(&b.name).contains(variant)))
            } else if hint_lower.contains("esp32") {
                boards
                    .iter()
                    .find(|b| base_fqbn_lower(&b.fqbn) == "esp32:esp32:esp32")
                    .or_else(|| {
                        boards
                            .iter()
                            .find(|b| b.fqbn.to_ascii_lowercase().contains("esp32"))
                    })
            } else if hint_lower.contains("uno") || hint_lower.contains("avr") {
                boards
                    .iter()
                    .find(|b| base_fqbn_lower(&b.fqbn) == "arduino:avr:uno")
                    .or_else(|| {
                        boards
                            .iter()
                            .find(|b| b.fqbn.to_ascii_lowercase().contains(":avr:"))
                    })
            } else {
                None
            }
        });

    if let Some(board) = matched {
        let installed = board.is_installed.unwrap_or(true);
        if installed {
            return serde_json::json!({
                "switched": true,
                "installed": true,
                "fqbn": board.fqbn,
                "name": board.name,
                "architecture": board.architecture,
                "previousFqbn": previous_fqbn,
                "reason": reason,
            });
        }
        return serde_json::json!({
            "switched": false,
            "installed": false,
            "requested": clean_hint,
            "fqbn": board.fqbn,
            "name": board.name,
            "platformId": board.platform_id,
            "reason": format!("Board '{}' ({}) is not installed yet.", board.name, board.fqbn),
        });
    }

    let suggestions: Vec<String> = boards
        .iter()
        .filter(|b| b.is_installed.unwrap_or(true))
        .take(5)
        .map(|b| format!("{} ({})", b.name, b.fqbn))
        .collect();
    serde_json::json!({
        "switched": false,
        "installed": false,
        "requested": clean_hint,
        "suggestions": suggestions,
        "reason": format!("No installed board matched '{}'.", clean_hint),
    })
}

pub(in crate::engine::agent_tools) async fn handle_set_target_board(
    current_fqbn: Option<&str>,
    args_val: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let args: SetTargetBoardArgs = serde_json::from_value(args_val)
        .map_err(|e| format!("Invalid set_target_board args: {}", e))?;
    if args.fqbn.trim().is_empty() {
        return Err("set_target_board requires a non-empty 'fqbn'.".to_string());
    }
    let boards = ToolchainEngine::get_default_boards().await;
    Ok(resolve_target_board_from_list(
        &boards,
        &args.fqbn,
        current_fqbn,
        args.reason.as_deref(),
    ))
}
