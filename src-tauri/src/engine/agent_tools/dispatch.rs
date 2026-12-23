// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::envelope::build_tool_result_envelope;
use super::handlers;
use crate::engine::process::ProcessCancel;
use crate::extensions::{ToolExecContext, ToolExecutionResult};
use crate::state::AppState;
use std::time::Instant;
use tauri::AppHandle;

pub async fn execute_agent_tool_with_context(
    state: &AppState,
    tool_name: &str,
    args_json: &str,
    sketch_dir: &str,
    fqbn: Option<&str>,
    app: Option<&AppHandle>,
    window_label: Option<&str>,
) -> Result<ToolExecutionResult, String> {
    execute_agent_tool_with_cancel(
        ToolExecContext {
            state,
            sketch_dir,
            fqbn,
            app,
            window_label,
        },
        tool_name,
        args_json,
        ProcessCancel::none(),
    )
    .await
}

pub async fn execute_agent_tool_with_cancel(
    ctx: ToolExecContext<'_>,
    tool_name: &str,
    args_json: &str,
    cancel: ProcessCancel,
) -> Result<ToolExecutionResult, String> {
    let ToolExecContext {
        state,
        sketch_dir,
        fqbn,
        app,
        window_label,
    } = ctx;
    let started = Instant::now();
    let args_val: serde_json::Value = if args_json.trim().is_empty() {
        serde_json::json!({})
    } else {
        serde_json::from_str(args_json)
            .map_err(|e| format!("Invalid JSON arguments for '{}': {}", tool_name, e))?
    };

    // Hardware safety guardrail: never allow autonomous upload or DTR/RTS reset here.
    if matches!(
        tool_name,
        "upload_sketch"
            | "pulse_board_reset"
            | "set_serial_dtr"
            | "set_serial_rts"
            | "reset_target_board"
    ) {
        return Err(format!(
            "Hardware safety guardrail: '{}' requires explicit user confirmation and cannot run as an autonomous agent tool.",
            tool_name
        ));
    }

    let result = match tool_name {
        "read_file" => handlers::handle_read_file(sketch_dir, args_val).await,
        "list_workspace_files" => handlers::handle_list_workspace_files(sketch_dir).await,
        "search_workspace" => handlers::handle_search_workspace(sketch_dir, args_val).await,
        "find_files" => handlers::handle_find_files(sketch_dir, args_val).await,
        "find_symbol" => handlers::handle_find_symbol(sketch_dir, args_val).await,
        "list_libraries" => handlers::handle_list_libraries(args_val).await,
        "library_info" => handlers::handle_library_info(args_val).await,
        "read_library_header" => handlers::handle_read_library_header(args_val).await,
        "library_api" => handlers::handle_library_api(args_val).await,
        "library_examples" => handlers::handle_library_examples(args_val).await,
        "library_migration" => handlers::handle_library_migration(args_val).await,
        "apply_patch" => {
            handlers::handle_apply_patch_with_cancel(
                state,
                sketch_dir,
                fqbn,
                app,
                window_label,
                args_val,
                cancel,
            )
            .await
        }
        "propose_file_edit" => handlers::handle_propose_file_edit(sketch_dir, args_val).await,
        "compile_active_sketch" => {
            handlers::handle_compile_active_sketch_with_cancel(
                state,
                sketch_dir,
                fqbn,
                app,
                window_label,
                cancel,
            )
            .await
        }
        "set_target_board" => handlers::handle_set_target_board(fqbn, args_val).await,
        "search_and_install_library" => {
            handlers::handle_search_and_install_library(state, args_val).await
        }
        "read_serial_snapshot" => handlers::handle_read_serial_snapshot(state, args_val).await,
        "get_compile_diagnostics" => {
            handlers::handle_get_compile_diagnostics(state, sketch_dir, window_label, args_val)
                .await
        }
        "query_attachment_chunks" => {
            handlers::handle_query_attachment_chunks(state, args_val).await
        }
        other => Err(format!("Unknown agent tool: '{}'", other)),
    };

    if matches!(tool_name, "apply_patch" | "propose_file_edit") {
        if let Ok(ref out) = result {
            if out["applied"].as_bool().unwrap_or(false) {
                state
                    .git_watcher
                    .notify_path_changed(sketch_dir, "agent")
                    .await;
            }
        }
    }

    let elapsed_ms = started.elapsed().as_millis() as u64;
    result.map(|output| {
        let envelope = build_tool_result_envelope(tool_name, &output);
        ToolExecutionResult {
            tool_name: tool_name.to_string(),
            success: true,
            output,
            error: None,
            elapsed_ms,
            envelope: Some(envelope),
        }
    })
}
