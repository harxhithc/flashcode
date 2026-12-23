// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AutonomyMode, CompileStateSnapshot } from "../ai/types.ts";
import type { AgentProgressMetrics } from "./types.ts";

export type AgentRunSummaryReason =
  | "max_steps_reached"
  | "no_progress"
  | "unchanged_diagnostics"
  | "aborted"
  | "completed"
  | "error"
  | "blocked_by_policy"
  | "fallback_unavailable";

export function formatActionableRunSummary(params: {
  reason: AgentRunSummaryReason;
  maxSteps?: number | undefined;
  autonomyMode: AutonomyMode;
  metrics: AgentProgressMetrics;
  pendingDiffCount: number;
  /** Exact blocker for failed/blocked runs (provider error, policy, missing runtime). */
  blocker?: string | undefined;
}): string {
  const { metrics, autonomyMode, pendingDiffCount } = params;

  if (params.reason === "completed") {
    return formatCompletedRunOutcome({ metrics, autonomyMode, pendingDiffCount });
  }

  let headline: string;
  switch (params.reason) {
    case "max_steps_reached":
      headline = `Stopped after reaching the maximum limit of ${params.maxSteps ?? 20} agent steps.`;
      break;
    case "unchanged_diagnostics":
      headline = `Stopped early: the same compiler diagnostic persisted across ${metrics.unchangedDiagnosticCount} consecutive checks without resolution.`;
      break;
    case "no_progress":
      headline = `Stopped early after ${Math.max(metrics.noEvidenceStreak, 1)} consecutive turns without new evidence or progress.`;
      break;
    case "aborted":
      headline = "Agent stopped by user.";
      break;
    case "error":
      headline = "Agent could not complete the run.";
      break;
    case "blocked_by_policy":
      headline = "Agent was blocked by the active enterprise policy.";
      break;
    case "fallback_unavailable":
      headline = "Autonomous tools are unavailable in this runtime.";
      break;
  }

  const diagnosticsLine =
    metrics.diagnostics.length > 0
      ? metrics.diagnostics.slice(0, 3).join(" | ")
      : metrics.compileState === "passed"
        ? "None (last compile passed)"
        : "None observed";

  const filesLine =
    metrics.filesChanged.length > 0
      ? `${metrics.filesChanged.join(", ")}${autonomyMode === "review" && pendingDiffCount > 0 ? " (staged for review)" : ""}`
      : "None";

  let compileStateLine: string;
  if (metrics.compileState === "passed") {
    compileStateLine = "Passed";
  } else if (metrics.compileState === "failed") {
    compileStateLine = metrics.diagnostics[0]
      ? `Failed (${metrics.diagnostics[0]})`
      : "Failed";
  } else {
    compileStateLine = "Not compiled yet";
  }

  let nextAction: string;
  if (params.reason === "unchanged_diagnostics") {
    nextAction =
      "Inspect the installed library header/signature for the failing symbol, or click Continue / Switch provider/model to try another model with this summary.";
  } else if (params.reason === "blocked_by_policy") {
    nextAction =
      "Allowlist the provider endpoint in the enterprise policy or switch to a loopback/approved provider, then click Continue.";
  } else if (params.reason === "fallback_unavailable") {
    nextAction = "Open this workspace in the FlashCode Desktop app to use autonomous tools.";
  } else if (params.reason === "error") {
    nextAction =
      "Resolve the blocker above, then click Continue or Switch provider/model to resume from this summary.";
  } else if (autonomyMode === "plan") {
    nextAction = "Switch to Review or Auto to apply this plan, or ask for a narrower plan.";
  } else if (autonomyMode === "review" && pendingDiffCount > 0) {
    nextAction = "Review and approve the staged diff(s), then compile to verify.";
  } else if (metrics.filesChanged.length > 0 && metrics.compileState === "not_run") {
    nextAction = "Compile the active sketch to verify the modified file(s), or click Continue.";
  } else if (metrics.compileState === "failed") {
    nextAction =
      "Click Continue or Switch provider/model to apply a targeted patch for the remaining diagnostic, or share the target library/header details.";
  } else if (params.reason === "no_progress") {
    nextAction =
      "Specify the target file or symbol to edit, or click Continue / Switch provider/model to resume from this summary.";
  } else {
    nextAction = "Click Continue to resume from this summary, or refine the task prompt.";
  }

  const blocker =
    params.blocker?.trim() ||
    (params.reason === "unchanged_diagnostics" ? metrics.diagnostics[0] : undefined);

  return [
    headline,
    "",
    ...(blocker ? [`- **Blocker:** ${blocker}`] : []),
    `- **Diagnostics found:** ${diagnosticsLine}`,
    `- **Files changed:** ${filesLine}`,
    `- **Current compile state:** ${compileStateLine}`,
    `- **Next recommended action:** ${nextAction}`,
  ].join("\n");
}

/**
 * Formats the persisted last-compile result as compact, authoritative context
 * for the agent system prompt. Keeps the model from rediscovering an already
 * known failure or contradicting a known-good build.
 */
export function formatPreviousCompileStateContext(
  snapshot: CompileStateSnapshot | null | undefined,
  currentFqbn?: string | null
): string {
  if (!snapshot) return "";
  const status = snapshot.success ? "PASSED" : "FAILED";
  const when =
    snapshot.updatedAtMs > 0 ? new Date(snapshot.updatedAtMs).toISOString() : "unknown time";
  const target = snapshot.fqbn || "unknown target";
  const targetNote =
    currentFqbn && snapshot.fqbn && snapshot.fqbn !== currentFqbn
      ? ` (from a different target; the current target is \`${currentFqbn}\` and must be re-compiled)`
      : "";
  const summary = snapshot.report.summary?.trim();
  const diagnostics = snapshot.report.diagnostics.slice(0, 5).map((d) => {
    const column = d.column ? `:${d.column}` : "";
    const message = d.message.length > 240 ? `${d.message.slice(0, 240)}…` : d.message;
    return `  - \`${d.file || "sketch"}:${d.line || 0}${column}\`: ${d.severity}: ${message}`;
  });

  const guidance = snapshot.success
    ? "This build already succeeded. Do not claim it failed unless you reproduce a failure; re-compile only after edits."
    : "Do not spend turns rediscovering these diagnostics. Fix them first, then re-compile to verify.";

  return [
    "## Previous compile state (persisted for this workspace)",
    `- Result: **${status}** for \`${target}\` at ${when}${targetNote}`,
    ...(summary ? [`- Summary: ${summary}`] : []),
    ...(diagnostics.length > 0
      ? ["- Known diagnostics:", ...diagnostics]
      : ["- Known diagnostics: none recorded"]),
    `- Guidance: ${guidance}`,
  ].join("\n");
}

/**
 * High-signal completion block for successful runs that changed code or
 * produced a compile result. Kept deterministic so the final chat message
 * always answers: what changed, did it compile, and what happens next.
 */
export function formatCompletedRunOutcome(params: {
  metrics: AgentProgressMetrics;
  autonomyMode: AutonomyMode;
  pendingDiffCount: number;
  /** Optional Phase 7 verifier verdict (passed/failed + human-readable summary). */
  verification?: { passed: boolean; summary: string } | undefined;
}): string {
  const { metrics, autonomyMode, pendingDiffCount } = params;
  const files = metrics.filesChanged;
  const stagedForReview = autonomyMode === "review" && pendingDiffCount > 0;
  const changedSummary =
    files.length > 0
      ? stagedForReview
        ? `Staged ${pendingDiffCount} change(s) for review in ${files.join(", ")}`
        : `Updated ${files.join(", ")}`
      : "No files changed";
  const compileResult =
    metrics.compileState === "passed"
      ? "Passed"
      : metrics.compileState === "failed"
        ? `Failed${metrics.diagnostics[0] ? ` — ${metrics.diagnostics[0]}` : ""}`
        : "Not run";
  const nextAction = stagedForReview
    ? "Review and approve the staged diff(s), then compile to verify."
    : metrics.compileState === "passed"
      ? "Done — compile passed."
      : metrics.compileState === "failed"
        ? "Fix the remaining diagnostic(s), then compile again or click Continue."
        : "Compile the active sketch to verify the change.";

  const lines = [
    "**Outcome**",
    `- **What was fixed:** ${changedSummary}`,
    `- **Compile result:** ${compileResult}`,
    `- **Files changed:** ${files.length > 0 ? files.join(", ") : "None"}`,
  ];
  if (metrics.compileState === "failed" && metrics.diagnostics.length > 0) {
    lines.push(`- **Remaining issue:** ${metrics.diagnostics.slice(0, 3).join(" | ")}`);
  }
  if (params.verification) {
    lines.push(`- **Verification:** ${params.verification.summary}`);
  }
  lines.push(`- **Next action:** ${nextAction}`);
  return lines.join("\n");
}

export function buildCompactResumeSummary(params: {
  userGoal: string;
  metrics: AgentProgressMetrics;
  autonomyMode: AutonomyMode;
  pendingDiffCount: number;
}): string {
  const { userGoal, metrics, autonomyMode, pendingDiffCount } = params;
  const clippedGoal = userGoal.length > 400 ? `${userGoal.slice(0, 397)}...` : userGoal;
  const parts = [
    `Original goal: ${clippedGoal}`,
    `Compile state: ${metrics.compileState}`,
    `Files changed: ${metrics.filesChanged.length > 0 ? metrics.filesChanged.join(", ") : "none"}`,
    `Pending staged diffs: ${autonomyMode === "review" ? pendingDiffCount : 0}`,
  ];
  if (metrics.diagnostics.length > 0) {
    parts.push(`Latest diagnostics: ${metrics.diagnostics.slice(0, 3).join(" | ")}`);
  }
  if (metrics.evidenceKeys.length > 0) {
    parts.push(`Evidence gathered: ${metrics.evidenceKeys.slice(-10).join(", ")}`);
  }
  return parts.join("\n");
}
