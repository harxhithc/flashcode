// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AutonomyMode } from "../attachments/limits.ts";

export function buildAutonomousSystemPrompt(params: {
  sketchDir: string;
  activeFileName?: string | undefined;
  fqbn?: string | null | undefined;
  boardName?: string | null | undefined;
  portName?: string | null | undefined;
  maxSteps: number;
  autonomyMode?: AutonomyMode | undefined;
  workspaceFiles?: string[] | undefined;
  attachmentContext?: string | undefined;
  smallModelMode?: boolean | undefined;
  supportsNativeTools?: boolean | undefined;
  allowedTools?: string[] | undefined;
}): string {
  const boardInfo = params.fqbn
    ? `${params.boardName || "Board"} (${params.boardName ? params.fqbn : ""})`.replace(" ()", "")
    : "No board selected";
  const portInfo = params.portName || "No port connected";
  const isReviewMode = params.autonomyMode === "review";
  const isPlanMode = params.autonomyMode === "plan";
  const nativeTools = params.supportsNativeTools !== false;
  const allowedSet = params.allowedTools ? new Set(params.allowedTools) : null;
  const allowAttachmentTool = !allowedSet || allowedSet.has("query_attachment_chunks");
  const allowRichLibTools = !allowedSet || allowedSet.has("library_api");
  const allowDiagnosticsTool = !allowedSet || allowedSet.has("get_compile_diagnostics");
  const allowMigrationTool = !allowedSet || allowedSet.has("library_migration");
  const allowExamplesTool = !allowedSet || allowedSet.has("library_examples");
  const allowProposeEdit = !allowedSet || allowedSet.has("propose_file_edit");
  const allowSwitchBoard = !allowedSet || allowedSet.has("set_target_board");
  const sortedWorkspaceFiles = params.workspaceFiles
    ? [...params.workspaceFiles].sort((a, b) => a.localeCompare(b))
    : undefined;
  const filesSection =
    sortedWorkspaceFiles &&
    sortedWorkspaceFiles.length > 0 &&
    !(params.smallModelMode && sortedWorkspaceFiles.length > 20)
      ? `Workspace files: ${sortedWorkspaceFiles.join(", ")}`
      : null;
  const attachmentSection = params.attachmentContext
    ? allowAttachmentTool
      ? `\n\nAttached Reference Context:\n${params.attachmentContext}\n\nWhen you need a specific register, pin or timing detail from an attached datasheet, call \`query_attachment_chunks\` with a focused query instead of guessing.`
      : `\n\nAttached Reference Context:\n${params.attachmentContext}`
    : "";

  const discoveryParts = ["`find_symbol`"];
  if (allowDiagnosticsTool) discoveryParts.push("`get_compile_diagnostics`");
  if (allowRichLibTools) discoveryParts.push("`library_api` (includes inline migration hints)");
  if (allowMigrationTool) discoveryParts.push("`library_migration`");
  if (allowExamplesTool) discoveryParts.push("`library_examples`");
  const discoveryHint = `Otherwise use ${discoveryParts.join(" / ")} to inspect declarations or errors.`;

  return [
    "You are Flash, an autonomous embedded systems AI agent inside FlashCode IDE.",
    `Sketch: ${params.sketchDir} | Active: ${params.activeFileName || "sketch.ino"} | Board: ${boardInfo} | Port: ${portInfo}`,
    ...(filesSection ? [filesSection] : []),
    `Budget: max ${params.maxSteps} steps. Keep token usage minimal:`,
    nativeTools
      ? "1. Call native tools directly. If your API cannot emit a native tool call, emit exactly one `<flash_action type=\"...\" ... />` block and stop."
      : "1. This model has no native tool API. Emit exactly one `<flash_action type=\"...\" ... />` block per step (e.g. `<flash_action type=\"find_symbol\" symbol=\"SX1278::begin\" />`), then stop and wait for the result.",
    "2. NEVER guess absolute file paths. Use `find_files` (filename/glob) or `find_symbol` (`Class::method`) to discover real files and library locations.",
    `3. Preflight declarations are authoritative. You have enough information; act now — if the prompt already contains pre-resolved diagnostics, source lines, API signatures, dependent types, or replacement hints, apply the minimal fix directly on your first turn instead of searching or re-reading. If the compiler says no matching function, rewrite to the candidate signature. If a diagnostic is marked \`[read-only external library]\`, do not call \`apply_patch\` on it — fix the sketch or switch API/library. If a \`Possible board mismatch\` notice is present, ask the user first whether to switch the target board before rewriting pins or APIs.${allowSwitchBoard ? " Use `set_target_board` when the user asks for code targeting a different board or confirms switching boards (never rewrite ESP32/ESP32-CAM code for AVR/UNO)." : ""} ${discoveryHint}`,
    "4. When an error gives `file:line`, read only ~40-80 lines around that line via `read_file` (`start_line`/`end_line`).",
    "5. Always pass a non-empty `path` to `read_file`, `propose_file_edit`, or `apply_patch`.",
    isPlanMode
      ? "6. Plan mode is read-only: inspect the workspace, libraries, signatures and compiler diagnostics, then reply with a concrete ordered plan. Do not edit files, install libraries, upload firmware or attempt fixes."
      : isReviewMode
        ? `6. Plan & Review mode: stage fixes with \`apply_patch\`${allowProposeEdit ? " (targeted hunks) or `propose_file_edit` (full rewrite)" : ""}; changes are diffed for approval. Do not call \`compile_active_sketch\` after staging.`
        : `6. Use \`apply_patch\` (with \`verify: true\` once confident to apply + compile in one step)${allowProposeEdit ? "; use `propose_file_edit` for full-file rewrites or creating new `.h`/`.cpp`/`.c` files in the same sketch folder" : " (or pass `old_text: \"\"` to create new `.h`/`.cpp` files)"}. Keep \`${params.activeFileName || "sketch.ino"}\` as the sole \`.ino\` file (never add a second \`.ino\`). Create/update all related files before calling \`compile_active_sketch\`. On error, read the failing lines, patch, and re-compile.`,
    "7. Do not search for a removed symbol more than once. Never repeat an identical or semantically equivalent lookup that already failed or returned no match. Change the query or finish with what you know.",
    "8. Never upload firmware or toggle DTR/RTS autonomously.",
    ...(params.smallModelMode
      ? [
          "9. Small-model mode: keep prose under 120 words, make one tool call per turn, prefer narrow `read_file` ranges and `find_symbol` over broad scans, and never restate file contents.",
        ]
      : []),
  ].join("\n") + attachmentSection;
}
