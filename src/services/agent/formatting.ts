// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { ToolExecutionResult } from "../ai.ts";
import type { AgentStepRecord, AgentStepStatus } from "./types.ts";

export function formatStepTitle(
  toolName: string,
  args: Record<string, unknown>,
  status: AgentStepStatus,
  output?: Record<string, unknown>,
  _error?: string
): string {
  const path = typeof args.path === "string" ? args.path : "";
  switch (toolName) {
    case "read_file":
      return path ? `Reading ${path}` : "Reading workspace file";
    case "list_workspace_files":
      return "Listing sketch workspace files";
    case "search_workspace":
      return "Searching workspace";
    case "find_files":
      return "Finding workspace files";
    case "find_symbol":
      return "Locating symbol";
    case "list_libraries":
      return "Listing installed libraries";
    case "library_info":
      return "Inspecting library";
    case "read_library_header":
      return "Reading library header";
    case "library_api":
      return "Inspecting library API";
    case "library_examples":
      return "Searching library examples";
    case "library_migration":
      return "Checking library migration";
    case "propose_file_edit":
      if (status === "running") return `Editing ${path || "sketch"}`;
      if (output?.noOp) return `No changes needed in ${path || "sketch"}`;
      if (output?.applied) {
        return output?.isNewFile ? `Created ${path || "file"}` : `Updated ${path || "sketch"}`;
      }
      return output?.isNewFile ? `Staged new ${path || "file"}` : `Staged diff for ${path || "sketch"}`;
    case "apply_patch":
      if (status === "running") return `Patching ${path || "sketch"}`;
      if (output?.dryRun) return `Validated patch (dry-run) for ${path || "sketch"}`;
      if (output?.noOp) return `No changes needed in ${path || "sketch"}`;
      if (output?.applied) {
        return output?.isNewFile ? `Created ${path || "file"}` : `Patched ${path || "sketch"}`;
      }
      return output?.isNewFile ? `Staged new ${path || "file"}` : `Staged patch for ${path || "sketch"}`;
    case "compile_active_sketch":
      if (status === "running") return "Compiling active sketch...";
      if (status === "success" && output?.success) return "Compiling (Passed ✓)";
      return "Compiling (Failed)";
    case "set_target_board":
      if (status === "running") return "Switching target board";
      if (status === "success" && output?.switched) return "Switched target board";
      return "Target board unavailable";
    case "search_and_install_library": {
      if (status === "awaiting_approval") return "Approve library install";
      if (status === "denied") return "Library install denied";
      if (status === "success") return "Installed library";
      return "Library lookup";
    }
    case "read_serial_snapshot":
      return "Reading Serial Monitor snapshot";
    case "get_compile_diagnostics":
      return "Inspecting structured compiler diagnostics";
    case "query_attachment_chunks":
      return "Searching attached datasheet";
    default:
      return toolName;
  }
}

export function stableArgsKey(args: Record<string, unknown>): string {
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) {
    normalized[key] = args[key];
  }
  try {
    return JSON.stringify(normalized);
  } catch {
    return String(args);
  }
}

export function summarizeToolArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args).filter(
    ([k, v]) =>
      k !== "new_content" && k !== "patch" && k !== "auto_apply" && v !== undefined
  );
  if (entries.length === 0) return "{}";
  return entries
    .map(([k, v]) => {
      const raw = typeof v === "string" ? v : JSON.stringify(v);
      const clipped = raw.length > 60 ? `${raw.slice(0, 57)}...` : raw;
      return `${k}: ${clipped}`;
    })
    .join(", ");
}

export function formatOutputPreview(output: Record<string, unknown>): string {
  if (typeof output.stderr === "string" && output.stderr.trim()) {
    return output.stderr.trim().slice(0, 800);
  }
  if (typeof output.content === "string") {
    return output.content.slice(0, 800);
  }
  if (Array.isArray(output.lines)) {
    return output.lines.slice(-20).join("\n").slice(0, 800);
  }
  const serialized = JSON.stringify(output, null, 2);
  return serialized.length > 800 ? `${serialized.slice(0, 797)}...` : serialized;
}

export function applyToolResultToStep(
  stepRecord: AgentStepRecord,
  tcName: string,
  args: Record<string, unknown>,
  toolRes: ToolExecutionResult
): void {
  stepRecord.elapsedMs = toolRes.elapsedMs;
  if (toolRes.success) {
    const compileFailed =
      tcName === "compile_active_sketch" && toolRes.output?.success === false;
    stepRecord.status = compileFailed ? "failed" : "success";
    const compileErr =
      compileFailed && typeof toolRes.output?.stderr === "string"
        ? toolRes.output.stderr.split("\n").find((l) => l.includes("error:")) ||
          toolRes.output.stderr.slice(0, 80)
        : undefined;
    stepRecord.title = formatStepTitle(
      tcName,
      args,
      stepRecord.status,
      toolRes.output,
      compileErr
    );
    stepRecord.outputPreview = formatOutputPreview(toolRes.output || {});
    if (compileFailed) {
      stepRecord.error =
        typeof toolRes.output?.stderr === "string"
          ? toolRes.output.stderr.slice(0, 600)
          : "Compilation failed.";
    }
  } else {
    stepRecord.status = "failed";
    stepRecord.error = toolRes.error || "Tool execution failed.";
    stepRecord.title = formatStepTitle(tcName, args, "failed", toolRes.output, stepRecord.error);
  }
}
