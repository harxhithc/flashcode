// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AutonomyMode } from "../attachments/limits.ts";
import {
  SETTINGS_KEYS,
  getBooleanSetting,
  getNumberSetting,
} from "../settingsStore.ts";

export const DEFAULT_MAX_AGENT_STEPS = 20;
export const MIN_AGENT_STEPS = 1;
export const MAX_AGENT_STEPS_CAP = 100;

/** Read-only tools that are safe to execute concurrently when non-duplicate. */
export const READ_ONLY_PARALLEL_TOOLS = new Set([
  "read_file",
  "list_workspace_files",
  "search_workspace",
  "find_files",
  "find_symbol",
  "list_libraries",
  "library_info",
  "read_library_header",
  "library_api",
  "library_examples",
  "library_migration",
  "query_attachment_chunks",
  "read_serial_snapshot",
  "get_compile_diagnostics",
]);

/** Focused 5-tool core subset for small/constrained models. */
export const CORE_SMALL_MODEL_TOOLS = [
  "read_file",
  "find_symbol",
  "apply_patch",
  "compile_active_sketch",
  "get_compile_diagnostics",
] as const;

/** Focused 5-tool set for preflight compiler-error fixes with resolved declarations. */
export const CORE_PREFLIGHT_REPAIR_TOOLS = [
  "apply_patch",
  "compile_active_sketch",
  "read_file",
  "search_and_install_library",
  "set_target_board",
] as const;

/** Focused 8-tool default set to minimize schema tokens and turn latency. */
export const CORE_DEFAULT_TOOLS = [
  "read_file",
  "find_files",
  "find_symbol",
  "library_api",
  "apply_patch",
  "compile_active_sketch",
  "search_and_install_library",
  "set_target_board",
] as const;

/** Focused read-only subset for Plan mode. */
export const CORE_PLAN_TOOLS = [
  "read_file",
  "find_files",
  "find_symbol",
  "library_api",
  "compile_active_sketch",
  "get_compile_diagnostics",
] as const;

/**
 * Plan mode is read-only: it may inspect the workspace, libraries and compiler
 * diagnostics, but it must never mutate files, install libraries or upload.
 */
export const PLAN_MODE_TOOL_NAMES = [
  ...READ_ONLY_PARALLEL_TOOLS,
  "compile_active_sketch",
] as const;

export const PLAN_MODE_TOOL_SET = new Set<string>(PLAN_MODE_TOOL_NAMES);

export const ALL_AGENT_TOOL_NAMES = [
  "read_file",
  "list_workspace_files",
  "search_workspace",
  "find_files",
  "find_symbol",
  "list_libraries",
  "library_info",
  "read_library_header",
  "library_api",
  "library_examples",
  "library_migration",
  "apply_patch",
  "propose_file_edit",
  "compile_active_sketch",
  "set_target_board",
  "search_and_install_library",
  "query_attachment_chunks",
  "read_serial_snapshot",
  "get_compile_diagnostics",
] as const;

export function selectAgentToolNames(params: {
  smallModelMode?: boolean | undefined;
  hasAttachments?: boolean | undefined;
  hasActivePort?: boolean | undefined;
  hasActiveBoard?: boolean | undefined;
  includeSerial?: boolean | undefined;
  includeSpecializedTools?: boolean | undefined;
  includeFileCreation?: boolean | undefined;
  isPreflightErrorFix?: boolean | undefined;
  autonomyMode?: AutonomyMode | undefined;
}): string[] {
  const isPlan = params.autonomyMode === "plan";
  const base: readonly string[] =
    !isPlan &&
    params.isPreflightErrorFix &&
    !params.includeFileCreation &&
    !params.includeSpecializedTools
      ? params.smallModelMode
        ? (["apply_patch", "compile_active_sketch", "read_file"] as const)
        : CORE_PREFLIGHT_REPAIR_TOOLS
      : params.smallModelMode
        ? CORE_SMALL_MODEL_TOOLS
        : params.includeSpecializedTools
          ? ALL_AGENT_TOOL_NAMES
          : isPlan
            ? CORE_PLAN_TOOLS
            : CORE_DEFAULT_TOOLS;
  const hasAttachments = Boolean(params.hasAttachments);
  const hasSerialContext = Boolean(params.hasActivePort) && Boolean(params.hasActiveBoard);
  const result = base.filter((name) => {
    if (isPlan && !PLAN_MODE_TOOL_SET.has(name)) return false;
    if (name === "query_attachment_chunks" && !hasAttachments) return false;
    if (name === "read_serial_snapshot" && !hasSerialContext) return false;
    return true;
  });
  if (!isPlan && params.includeFileCreation) {
    if (!result.includes("propose_file_edit")) {
      result.push("propose_file_edit");
    }
    if (!params.smallModelMode && !result.includes("list_workspace_files")) {
      result.push("list_workspace_files");
    }
  }
  if (!params.smallModelMode && !params.includeSpecializedTools) {
    if (hasAttachments && !result.includes("query_attachment_chunks")) {
      result.push("query_attachment_chunks");
    }
    if (
      hasSerialContext &&
      (params.includeSerial || isPlan) &&
      !result.includes("read_serial_snapshot")
    ) {
      result.push("read_serial_snapshot");
    }
  }
  return result;
}

export const DEFAULT_TOOL_TIMEOUT_MS = 15_000;
export const COMPILE_TOOL_TIMEOUT_MS = 120_000;
export const LIBRARY_INSTALL_TOOL_TIMEOUT_MS = 60_000;
export const HARDWARE_TOOL_TIMEOUT_MS = 60_000;
export const REPAIR_CONTEXT_TIMEOUT_MS = 10_000;

export const HARDWARE_RESTRICTED_TOOLS = new Set([
  "upload_sketch",
  "pulse_board_reset",
  "set_serial_dtr",
  "set_serial_rts",
  "reset_target_board",
]);

export function clampMaxAgentSteps(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MAX_AGENT_STEPS;
  }
  return Math.max(MIN_AGENT_STEPS, Math.min(MAX_AGENT_STEPS_CAP, Math.round(raw)));
}

export function getConfiguredAgentUntilResolved(): boolean {
  return getBooleanSetting(SETTINGS_KEYS.AGENT_RUN_UNTIL_RESOLVED, false);
}

export function getConfiguredMaxAgentSteps(): number {
  if (getConfiguredAgentUntilResolved()) {
    return MAX_AGENT_STEPS_CAP;
  }
  return clampMaxAgentSteps(
    getNumberSetting(
      SETTINGS_KEYS.AGENT_MAX_STEPS,
      DEFAULT_MAX_AGENT_STEPS,
      MIN_AGENT_STEPS,
      MAX_AGENT_STEPS_CAP
    )
  );
}

export function getConfiguredAutoApproveLibraries(): boolean {
  return getBooleanSetting(SETTINGS_KEYS.AGENT_AUTO_APPROVE_LIBRARIES, false);
}

export function getDefaultToolTimeoutMs(
  toolName: string,
  overrideMs?: number | Partial<Record<string, number>>
): number {
  if (typeof overrideMs === "number" && Number.isFinite(overrideMs) && overrideMs > 0) {
    return overrideMs;
  }
  if (overrideMs && typeof overrideMs === "object") {
    const specific = overrideMs[toolName];
    if (typeof specific === "number" && Number.isFinite(specific) && specific > 0) {
      return specific;
    }
  }
  if (toolName === "compile_active_sketch") return COMPILE_TOOL_TIMEOUT_MS;
  if (toolName === "search_and_install_library") return LIBRARY_INSTALL_TOOL_TIMEOUT_MS;
  if (HARDWARE_RESTRICTED_TOOLS.has(toolName)) return HARDWARE_TOOL_TIMEOUT_MS;
  return DEFAULT_TOOL_TIMEOUT_MS;
}
