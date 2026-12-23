// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

pub use crate::extensions::ToolResultEnvelope;

pub fn build_tool_result_envelope(
    tool_name: &str,
    output: &serde_json::Value,
) -> ToolResultEnvelope {
    let mut ok = true;
    let mut next: Option<String> = None;

    let summary = match tool_name {
        "read_file" => {
            let path = output["path"].as_str().unwrap_or("file");
            let start = output["startLine"].as_u64().unwrap_or(1);
            let end = output["endLine"].as_u64().unwrap_or(start);
            let truncated = output["truncated"].as_bool().unwrap_or(false);
            if truncated {
                if let Some(next_start) = output["nextStartLine"].as_u64() {
                    next = Some(format!(
                        "Read more with start_line={} or apply your patch now.",
                        next_start
                    ));
                }
            }
            format!("Read {} lines {}-{}", path, start, end)
        }
        "list_workspace_files" => {
            let count = output["files"].as_array().map(|a| a.len()).unwrap_or(0);
            format!("Listed {} workspace file(s)", count)
        }
        "search_workspace" => {
            let count = output["matches"].as_array().map(|a| a.len()).unwrap_or(0);
            let query = output["query"].as_str().unwrap_or("");
            if count == 0 {
                next = Some(
                    "No matches found; try find_symbol, library_api, or widen scope to 'all'."
                        .to_string(),
                );
            }
            format!("Found {} match(es) for '{}'", count, query)
        }
        "find_files" => {
            let count = output["count"]
                .as_u64()
                .or_else(|| output["files"].as_array().map(|a| a.len() as u64))
                .unwrap_or(0);
            let pattern = output["pattern"].as_str().unwrap_or("");
            format!("Found {} file(s) matching '{}'", count, pattern)
        }
        "find_symbol" => {
            let count = output["matches"].as_array().map(|a| a.len()).unwrap_or(0);
            let sym = output["symbol"].as_str().unwrap_or("");
            if count == 0 {
                next = Some(
                    "No symbol match; call library_migration or library_api for the target library."
                        .to_string(),
                );
            }
            format!("Found {} declaration match(es) for '{}'", count, sym)
        }
        "list_libraries" => {
            let count = output["count"].as_u64().unwrap_or(0);
            format!("Listed {} installed library(s)", count)
        }
        "library_info" => {
            let name = output["name"].as_str().unwrap_or("library");
            let ver = output["version"].as_str().unwrap_or("");
            format!("Inspected {} {}", name, ver).trim().to_string()
        }
        "read_library_header" => {
            let lib = output["library"].as_str().unwrap_or("library");
            let path = output["path"].as_str().unwrap_or("header");
            format!("Read {}/{}", lib, path)
        }
        "library_api" => {
            let lib = output["library"].as_str().unwrap_or("library");
            let ver = output["version"].as_str().unwrap_or("");
            let mcount = output["methods"].as_array().map(|a| a.len()).unwrap_or(0);
            let dt_count = output["dependentTypes"]
                .as_array()
                .map(|a| a.len())
                .unwrap_or(0);
            let rep_count = output["replacements"]
                .as_array()
                .map(|a| a.len())
                .unwrap_or(0);
            if rep_count > 0 {
                next = Some(
                    "Use the replacement signature/symbol with apply_patch to fix the sketch."
                        .to_string(),
                );
            } else if mcount > 0 {
                next = Some("Apply the matching signature with apply_patch.".to_string());
            }
            if rep_count > 0 {
                format!(
                    "Extracted {} method(s), {} dependent type(s), and {} migration replacement(s) from {} {}",
                    mcount, dt_count, rep_count, lib, ver
                )
                .trim()
                .to_string()
            } else {
                format!(
                    "Extracted {} method(s) and {} dependent type(s) from {} {}",
                    mcount, dt_count, lib, ver
                )
                .trim()
                .to_string()
            }
        }
        "library_examples" => {
            let lib = output["library"].as_str().unwrap_or("library");
            let count = output["matches"].as_array().map(|a| a.len()).unwrap_or(0);
            if count == 0 {
                next = Some("Try a broader query or inspect headers with library_api.".to_string());
            }
            format!("Found {} example snippet(s) in {}", count, lib)
        }
        "library_migration" => {
            let lib = output["library"].as_str().unwrap_or("library");
            let ver = output["installedVersion"].as_str().unwrap_or("");
            let rep_count = output["replacements"]
                .as_array()
                .map(|a| a.len())
                .unwrap_or(0);
            if rep_count > 0 {
                next = Some(
                    "Use the suggested replacement symbol and apply_patch to migrate the sketch."
                        .to_string(),
                );
            }
            format!(
                "Found {} migration replacement(s) for {} {}",
                rep_count, lib, ver
            )
            .trim()
            .to_string()
        }
        "apply_patch" => {
            let path = output["path"].as_str().unwrap_or("file");
            let dry_run = output["dryRun"].as_bool().unwrap_or(false);
            let no_op = output["noOp"].as_bool().unwrap_or(false);
            let applied = output["applied"].as_bool().unwrap_or(false);
            let staged = output["staged"].as_bool().unwrap_or(false);
            if dry_run {
                next = Some("Re-run apply_patch without dry_run to commit changes.".to_string());
                format!("Dry-run validated patch for {}", path)
            } else if no_op {
                next = Some("Provide a different edit or run compile_active_sketch.".to_string());
                format!("No changes needed in {} (no-op patch)", path)
            } else if applied {
                let verified = output["verification"]["compiled"]
                    .as_bool()
                    .unwrap_or(false);
                if verified {
                    let comp_ok = output["verification"]["success"].as_bool().unwrap_or(false);
                    ok = comp_ok;
                    next = if comp_ok {
                        Some("Compile verification passed; summarize the fix.".to_string())
                    } else {
                        Some(
                            "Inspect verification diagnostics and patch the remaining error."
                                .to_string(),
                        )
                    };
                    format!(
                        "Patched {} and verified compile ({})",
                        path,
                        if comp_ok { "passed" } else { "failed" }
                    )
                } else {
                    next = Some("Run compile_active_sketch to verify the patch.".to_string());
                    format!("Patched {}", path)
                }
            } else if staged {
                next = Some("Diff staged for user review.".to_string());
                format!("Staged patch for {}", path)
            } else {
                format!("Processed patch for {}", path)
            }
        }
        "propose_file_edit" => {
            let path = output["path"].as_str().unwrap_or("file");
            let no_op = output["noOp"].as_bool().unwrap_or(false);
            let applied = output["applied"].as_bool().unwrap_or(false);
            if no_op {
                format!("No changes needed in {} (no-op edit)", path)
            } else if applied {
                next = Some("Run compile_active_sketch to verify the edit.".to_string());
                format!("Updated {}", path)
            } else {
                next = Some("Diff staged for user review.".to_string());
                format!("Staged edit for {}", path)
            }
        }
        "compile_active_sketch" => {
            let compiled_ok = output["success"].as_bool().unwrap_or(false);
            ok = compiled_ok;
            next = if compiled_ok {
                Some("Build succeeded; summarize the verified result.".to_string())
            } else {
                Some(
                    "Call get_compile_diagnostics for structured errors or patch the failing line."
                        .to_string(),
                )
            };
            if compiled_ok {
                "Compile succeeded with zero errors".to_string()
            } else {
                "Compile failed with diagnostics".to_string()
            }
        }
        "get_compile_diagnostics" => {
            let diag_ok = output["success"].as_bool().unwrap_or(false);
            let count = output["diagnostics"]
                .as_array()
                .map(|a| a.len())
                .unwrap_or(0);
            ok = diag_ok || count > 0;
            if count > 0 {
                next = Some(
                    "Use library_api/library_migration if an API changed, or apply_patch directly."
                        .to_string(),
                );
            }
            output["summary"]
                .as_str()
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("Parsed {} structured diagnostic(s)", count))
        }
        "search_and_install_library" => {
            let status = output["status"].as_str().unwrap_or("");
            let lib = output["libraryName"].as_str().unwrap_or("library");
            if status == "failed" {
                ok = false;
            }
            format!("Library '{}' status: {}", lib, status)
        }
        "set_target_board" => {
            let switched = output["switched"].as_bool().unwrap_or(false);
            if switched {
                let name = output["name"].as_str().unwrap_or("board");
                let fqbn = output["fqbn"].as_str().unwrap_or("");
                next = Some(
                    "Target board switched; run compile_active_sketch or apply_patch(verify: true) to verify."
                        .to_string(),
                );
                format!("Switched target board to {} ({})", name, fqbn)
            } else {
                ok = false;
                let req = output["requested"].as_str().unwrap_or("board");
                next = Some(
                    "Tell the user to install or select the requested board core; do not rewrite code for the wrong board."
                        .to_string(),
                );
                format!("Target board '{}' is not installed or unavailable", req)
            }
        }
        "query_attachment_chunks" => {
            let count = output["count"].as_u64().unwrap_or(0);
            format!("Retrieved {} datasheet excerpt(s)", count)
        }
        "read_serial_snapshot" => {
            let count = output["count"].as_u64().unwrap_or(0);
            format!("Read {} serial monitor line(s)", count)
        }
        _ => format!("Executed {}", tool_name),
    };

    ToolResultEnvelope {
        ok,
        summary,
        data: output.clone(),
        next,
    }
}
