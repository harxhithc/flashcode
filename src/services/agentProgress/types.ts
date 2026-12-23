// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

export type CompileState = "not_run" | "passed" | "failed";

export interface AgentProgressMetrics {
  noEvidenceStreak: number;
  repeatedSemanticCallCount: number;
  unchangedDiagnosticCount: number;
  filesChanged: string[];
  compileState: CompileState;
  evidenceKeys: string[];
  diagnostics: string[];
}

export interface ToolEvaluationResult {
  productive: boolean;
  addedEvidenceKeys: string[];
  changedFile: string | undefined;
  changedCompileState: boolean;
  diagnosticHash: string | undefined;
  unchangedDiagnostic: boolean;
}

export interface SemanticCallDescriptor {
  baseKey: string;
  scope: "workspace" | "libraries" | "all";
}

export const ACTION_TOOLS = new Set([
  "apply_patch",
  "propose_file_edit",
  "compile_active_sketch",
  "search_and_install_library",
]);

export const SEMANTIC_LOOKUP_TOOLS = new Set([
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
]);
