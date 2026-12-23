// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

/** Deterministic planner and verifier subagents. */

import type { AgentProgressMetrics } from "./agentProgress/types.ts";
import type { AutonomyMode } from "./attachments/limits.ts";

export interface PlannerDiagnostic {
  file: string;
  line?: number | undefined;
  message: string;
}

export interface PlannerPlan {
  /** True when diagnostics span more than one source file. */
  multiFile: boolean;
  files: string[];
  steps: string[];
  risks: string[];
  verification: string;
}

const RAW_DIAGNOSTIC_LINE =
  /^\s*(.+?\.(?:ino|cpp|cxx|cc|c|h|hpp)):(\d+)(?::\d+)?:\s*(?:fatal\s+)?(?:error|warning):\s*(.+)$/i;
const PREFLIGHT_DIAGNOSTIC_LINE =
  /^\s*(?:\d+\.\s*)?\[(?:Error|Warning)\]\s*(.+?\.(?:ino|cpp|cxx|cc|c|h|hpp)):(\d+)(?::\d+)?:\s*(.+)$/i;

export function extractPlannerDiagnostics(text: string): PlannerDiagnostic[] {
  if (!text) return [];
  const out: PlannerDiagnostic[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = RAW_DIAGNOSTIC_LINE.exec(line) ?? PREFLIGHT_DIAGNOSTIC_LINE.exec(line);
    if (!match) continue;
    const file = match[1]!.trim();
    const lineNo = Number.parseInt(match[2]!, 10);
    const message = match[3]!.trim();
    const key = `${file}:${Number.isFinite(lineNo) ? lineNo : 0}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      file,
      ...(Number.isFinite(lineNo) ? { line: lineNo } : {}),
      message,
    });
  }
  return out;
}

function shortMessage(message: string, max = 160): string {
  const clipped = message.replace(/\s+/g, " ").trim();
  return clipped.length > max ? `${clipped.slice(0, max - 1)}…` : clipped;
}

const MULTI_FILE_INTENT_RE =
  /\b(?:multi(?:ple)?[\s-]*(?:files?|modules?|components?)|separate\s+(?:files?|headers?|\.h\b|\.cpp\b)|different\s+files?|2\s+files?|two\s+files?|several\s+files?|same\s+(?:sketch\s+)?folder|split\s+(?:it|this|code|logic|sketch|into)|refactor(?:ing)?\s+(?:into|code|sketch|with|to\s+separate)|\.h\s*(?:and|\/|&)\s*\.?cpp|\.cpp\s*(?:and|\/|&)\s*\.?h|header\s+(?:and|&)\s+(?:source|cpp)|create\s+(?:a\s+)?(?:new\s+)?(?:header|module|[a-z0-9_]+\.(?:h|hpp|cpp|c))\b)\b/i;

export function isMultiFileCreationGoal(userGoal?: string): boolean {
  if (!userGoal) return false;
  const rawHeaderIdx = userGoal.indexOf("## 1. Exact Diagnostics");
  const userPortion = rawHeaderIdx >= 0 ? userGoal.slice(0, rawHeaderIdx) : userGoal;
  return MULTI_FILE_INTENT_RE.test(userPortion);
}

export function buildPlannerPlan(params: {
  userGoal?: string | undefined;
  diagnostics?: PlannerDiagnostic[] | undefined;
  activeFileName?: string | undefined;
  workspaceFiles?: string[] | undefined;
}): PlannerPlan {
  const diagnostics = params.diagnostics ?? [];
  const byFile = new Map<string, PlannerDiagnostic[]>();
  for (const diag of diagnostics) {
    const list = byFile.get(diag.file) ?? [];
    list.push(diag);
    byFile.set(diag.file, list);
  }

  const files = [...byFile.keys()];
  const multiFileCreation = isMultiFileCreationGoal(params.userGoal);
  const multiFile = files.length > 1 || multiFileCreation;
  const activeName = params.activeFileName?.trim() || "the active sketch";
  const inoEntry =
    params.workspaceFiles?.find((f) => /\.ino$/i.test(f)) ||
    (/\.ino$/i.test(activeName) ? activeName : "sketch.ino");
  const steps: string[] = [];

  if (files.length > 1) {
    steps.push(
      `Multi-file migration detected (${files.length} files). Finish and compile one file at a time before moving to the next.`
    );
  }

  if (files.length > 0) {
    for (const file of files) {
      const first = byFile.get(file)![0]!;
      const location = first.line ? ` around line ${first.line}` : "";
      steps.push(
        `Inspect ${file}${location} and apply the minimal fix for: ${shortMessage(first.message)}.`
      );
    }
  } else if (multiFileCreation) {
    steps.push(
      `Keep ${inoEntry} as the sole .ino entry point (setup()/loop()); do NOT create a second .ino file.`
    );
    steps.push(
      "Create paired .h (with #pragma once, #include <Arduino.h>, declarations) and .cpp (with #include \"<module>.h\", #include <Arduino.h>, implementations) files in the same sketch folder using propose_file_edit."
    );
    steps.push(
      `Update ${inoEntry} to #include the new header(s) and call the module functions before compiling.`
    );
  } else {
    const goalSummary = params.userGoal
      ? shortMessage(params.userGoal.split(/\r?\n/)[0] ?? "", 110)
      : "";
    steps.push(
      goalSummary
        ? `Inspect ${activeName} for "${goalSummary}", confirm the target file and symbol, then propose the minimal patch.`
        : `Inspect ${activeName}, confirm the target file and symbol, then propose the minimal patch.`
    );
  }

  steps.push(`Compile ${activeName} to verify the patch and stop when diagnostics are clean.`);

  const risks: string[] = [];
  const joined = diagnostics.map((d) => d.message.toLowerCase()).join("\n");
  if (/no matching (function|constructor|call)/.test(joined)) {
    risks.push(
      "API signature changed — rewrite the call to the preflight candidate signature instead of searching for the old one."
    );
  }
  if (/has no member named|no member named/.test(joined)) {
    risks.push(
      "A member was removed — resolve the replacement symbol with library_migration/library_api before editing."
    );
  }
  if (multiFileCreation) {
    risks.push(
      "Arduino .cpp files do not auto-include <Arduino.h> or auto-prototype functions; explicitly add #include <Arduino.h> and #include \"<module>.h\"."
    );
    risks.push(
      `Creating a second .ino file alongside ${inoEntry} causes duplicate setup()/loop() compile errors; put modular code in .h/.cpp files.`
    );
  }
  if (!params.workspaceFiles?.length && files.length === 0 && !multiFileCreation) {
    risks.push("Workspace file list was not preloaded; use find_files/find_symbol once to locate the real path.");
  }

  return {
    multiFile,
    files,
    steps,
    risks,
    verification: multiFileCreation
      ? "Create/update all .h, .cpp, and .ino files first, then compile once to confirm zero errors."
      : "Compile after each file and stop when diagnostics are clean.",
  };
}

export function formatPlannerPlan(plan: PlannerPlan): string {
  const lines = ["## Deterministic Plan"];
  if (plan.files.length > 0) {
    lines.push(`- Target files: ${plan.files.join(", ")}`);
  }
  lines.push("- Steps:");
  plan.steps.forEach((step, index) => {
    lines.push(`  ${index + 1}. ${step}`);
  });
  if (plan.risks.length > 0) {
    lines.push("- Risks:");
    for (const risk of plan.risks) lines.push(`  - ${risk}`);
  }
  lines.push(`- Verification: ${plan.verification}`);
  return lines.join("\n");
}

export interface VerifierCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface VerifierVerdict {
  passed: boolean;
  checks: VerifierCheck[];
  summary: string;
}

/**
 * Verifies a finished patch run: files changed, compile was attempted, compile
 * passed, no diagnostics remain, and auto-mode left no unreviewed diffs. In
 * Plan & Review mode compile is intentionally deferred until approval, so those
 * checks report as deferred rather than failed.
 */
export function verifyAgentPatch(params: {
  metrics: Pick<
    AgentProgressMetrics,
    "filesChanged" | "compileState" | "diagnostics"
  >;
  autonomyMode: AutonomyMode;
  pendingDiffCount: number;
}): VerifierVerdict {
  const { metrics, autonomyMode, pendingDiffCount } = params;
  const stagedReview = autonomyMode === "review" && pendingDiffCount > 0;
  const changed = metrics.filesChanged.length > 0;
  const compileRan = metrics.compileState !== "not_run";
  const compilePassed = metrics.compileState === "passed";
  const diagnosticsClear = metrics.diagnostics.length === 0;

  const checks: VerifierCheck[] = [
    {
      name: "files_changed",
      passed: changed,
      detail: changed ? metrics.filesChanged.join(", ") : "No files changed.",
    },
    {
      name: "compile_verified",
      passed: stagedReview || compileRan,
      detail: stagedReview
        ? "Compile deferred until the staged diff is approved."
        : compileRan
          ? "Compile result captured."
          : "No compile result was produced.",
    },
    {
      name: "compile_passed",
      passed: stagedReview || compilePassed,
      detail: stagedReview
        ? "Awaiting review before compile."
        : compilePassed
          ? "Compile passed."
          : metrics.diagnostics[0] ?? "Compile failed.",
    },
    {
      name: "no_pending_diagnostics",
      passed: stagedReview || diagnosticsClear,
      detail: stagedReview
        ? "Diagnostics will be re-checked after approval."
        : diagnosticsClear
          ? "No diagnostics remain."
          : metrics.diagnostics[0] ?? "Diagnostics remain.",
    },
    {
      name: "no_unreviewed_diffs",
      passed: autonomyMode === "review" ? true : pendingDiffCount === 0,
      detail:
        autonomyMode === "review"
          ? "Diffs are staged for review."
          : pendingDiffCount === 0
            ? "No unreviewed diffs."
            : `${pendingDiffCount} diff(s) are still pending.`,
    },
  ];

  const failed = checks.filter((check) => !check.passed);
  return {
    passed: failed.length === 0,
    checks,
    summary:
      failed.length === 0
        ? stagedReview
          ? "Passed: patch staged for review; compile deferred."
          : "Passed: patch applied and compile verified."
        : `Failed: ${failed[0]!.name} — ${failed[0]!.detail}`,
  };
}
