// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { ToolExecutionResult } from "../../ai.ts";
import { formatCompletedRunOutcome } from "../../agentProgress/summaries.ts";
import { verifyAgentPatch, type VerifierVerdict } from "../../agentSubagents.ts";
import { buildToolResultEnvelope } from "../envelope.ts";
import { applyToolResultToStep, formatStepTitle } from "../formatting.ts";
import { executeToolWithGuard } from "../toolExecution.ts";
import {
  REPAIR_CONTEXT_TIMEOUT_MS,
  getDefaultToolTimeoutMs,
} from "../toolPolicy.ts";
import { userExplicitlyRequestedExplanation } from "../turnHeuristics.ts";
import type { AgentRunResult, AgentStepRecord } from "../types.ts";
import {
  emitSteps,
  emitTrace,
  normalizeRepairKey,
  type RunContext,
  type RunState,
  type TurnExecutionSignals,
} from "./context.ts";
import { withTimeout } from "../../ai/providerChat/retry.ts";
import {
  abortStep,
  buildAbortedResult,
  buildLoopResult,
  buildNoProgressResult,
  finishRun,
} from "./summary.ts";

export function escalateReasoning(
  ctx: RunContext,
  state: RunState,
  reason: "compile_failed" | "diagnosis_miss"
): void {
  const prev = state.reasoningEffort;
  if (state.reasoningEffort === "low") {
    state.reasoningEffort = "medium";
    state.turnMaxTokens = 4096;
  } else if (reason === "compile_failed" && ctx.tracker.unchangedDiagnosticCount >= 1) {
    state.reasoningEffort = "high";
    state.turnMaxTokens = 4096;
  }
  if (state.reasoningEffort !== prev) {
    emitTrace(ctx.deps, {
      type: "reasoning_escalated",
      reason,
      reasoningEffort: state.reasoningEffort,
      maxTokens: state.turnMaxTokens,
    });
  }
}

export function resetReasoningForRoutineTurn(state: RunState): void {
  state.reasoningEffort = "low";
  state.turnMaxTokens = 2048;
}

function formatVerifyDiagnosticsAsLogs(diags: unknown): string {
  if (!Array.isArray(diags)) return "";
  return diags
    .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === "object")
    .map((d) => {
      const file = typeof d.file === "string" && d.file.trim() ? d.file.trim() : "sketch.ino";
      const line = typeof d.line === "number" && d.line > 0 ? d.line : 1;
      const col = typeof d.column === "number" && d.column > 0 ? `:${d.column}` : "";
      const sev = typeof d.severity === "string" && d.severity.trim() ? d.severity.trim() : "error";
      const msg = typeof d.message === "string" ? d.message.trim() : "";
      return msg ? `${file}:${line}${col}: ${sev}: ${msg}` : "";
    })
    .filter((line) => line.length > 0)
    .join("\n");
}

export async function maybeEnrichCompileFailure(
  ctx: RunContext,
  state: RunState,
  toolRes: ToolExecutionResult
): Promise<void> {
  if (ctx.params.signal.aborted || !toolRes.success) return;
  const verif =
    toolRes.output?.verification && typeof toolRes.output.verification === "object"
      ? (toolRes.output.verification as Record<string, unknown>)
      : null;
  const isDirectCompileFailure = toolRes.output?.success === false;
  const isVerifyCompileFailure = verif?.compiled === true && verif?.success === false;
  if (!isDirectCompileFailure && !isVerifyCompileFailure) return;

  const rawStderr = typeof toolRes.output?.stderr === "string" ? toolRes.output.stderr : "";
  const rawStdoutTail =
    typeof toolRes.output?.stdoutTail === "string"
      ? toolRes.output.stdoutTail
      : typeof toolRes.output?.stdout_tail === "string"
        ? toolRes.output.stdout_tail
        : "";
  const verifStderr = typeof verif?.stderr === "string" ? verif.stderr : "";
  const verifStdoutTail =
    typeof verif?.stdoutTail === "string"
      ? verif.stdoutTail
      : typeof verif?.stdout_tail === "string"
        ? verif.stdout_tail
        : "";
  const verifDiagLogs = isVerifyCompileFailure
    ? formatVerifyDiagnosticsAsLogs(verif?.diagnostics)
    : "";
  const combinedLogs = [rawStdoutTail, rawStderr, verifStdoutTail, verifStderr, verifDiagLogs]
    .filter((s) => s.trim().length > 0)
    .join("\n");
  if (!combinedLogs.trim() && !isVerifyCompileFailure) return;
  try {
    const repairTokenBudget = ctx.params.capability?.smallModelMode ? 1_000 : 1_800;
    const repairCtx = await withTimeout(
      ctx.buildRepairCtx(ctx.params.sketchDir, state.activeFqbn, combinedLogs, repairTokenBudget),
      REPAIR_CONTEXT_TIMEOUT_MS,
      () => null
    );
    const trimmedContext = repairCtx?.promptContext?.trim();
    if (ctx.params.signal.aborted || !trimmedContext) return;
    const ctxKey = normalizeRepairKey(trimmedContext);
    if (state.seenRepairContextKeys.has(ctxKey)) {
      return;
    }
    state.seenRepairContextKeys.add(ctxKey);
    state.messages.push({
      role: "user",
      content: `[PINNED_REPAIR_CONTEXT] Preflight declarations are authoritative. You have enough information; act now.\n${trimmedContext}`,
    });
  } catch {
    // Non-fatal repair context enrichment failure
  }
}

export function checkUnchangedDiagnosticsStop(
  ctx: RunContext,
  state: RunState,
  stepIdx: number
): AgentRunResult | null {
  if (ctx.tracker.unchangedDiagnosticCount < 3) return null;
  emitTrace(ctx.deps, {
    type: "loop_breaker",
    stepIndex: stepIdx,
    action: "stop_unchanged_diagnostics",
    unchangedDiagnosticCount: ctx.tracker.unchangedDiagnosticCount,
  });
  return buildNoProgressResult(ctx, state, "unchanged_diagnostics");
}

export function handleTurnProgressOutcome(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  turnProductive: boolean
): void {
  ctx.tracker.recordTurnOutcome(turnProductive);
  if (turnProductive) {
    state.correctiveInjectedForStreak = false;
    state.softSteerInjectedForStreak = false;
    state.forcedDirectiveInjected = false;
    state.forceActionOnlyNextTurn = false;
    return;
  }
  const streak = ctx.tracker.noEvidenceStreak;
  const known = ctx.tracker.summarizeKnownEvidence();
  const escalations: Array<{
    when: boolean;
    action: "corrective_message" | "soft_steer" | "force_action";
    mark: () => void;
    content: string;
  }> = [
    {
      when: streak === 2 && !state.correctiveInjectedForStreak,
      action: "corrective_message",
      mark: () => {
        state.correctiveInjectedForStreak = true;
      },
      content: known
        ? `You already know: ${known}. Do not search again. Apply the fix or compile.`
        : "Recent lookups returned no new evidence. Do not search again. Apply the fix, compile, or ask the user.",
    },
    {
      when: streak === 4 && !state.softSteerInjectedForStreak,
      action: "soft_steer",
      mark: () => {
        state.softSteerInjectedForStreak = true;
      },
      content: known
        ? `Soft guidance (${streak} turns without new evidence): rely on what you already know (${known}) and apply a targeted edit with \`apply_patch\` or run \`compile_active_sketch\`.`
        : `Soft guidance (${streak} turns without new evidence): stop repeating searches, apply a minimal patch or compile, or explain the missing information.`,
    },
    {
      when: streak >= 6 && !state.forcedDirectiveInjected,
      action: "force_action",
      mark: () => {
        state.forcedDirectiveInjected = true;
        state.forceActionOnlyNextTurn = true;
      },
      content: `LOOP BREAKER: ${streak} consecutive turns produced no new evidence${known ? ` (known: ${known})` : ""}. Your next turn MUST patch a file (apply_patch / propose_file_edit), run compile_active_sketch, or reply to the user explaining the blocker. Further searches will stop the run.`,
    },
  ];
  const hit = escalations.find((e) => e.when);
  if (!hit) return;
  hit.mark();
  state.messages.push({ role: "user", content: hit.content });
  emitTrace(ctx.deps, {
    type: "loop_breaker",
    stepIndex: stepIdx,
    action: hit.action,
    noEvidenceStreak: streak,
  });
}

function buildVerifiedPassResult(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  summaryLead: string
): AgentRunResult {
  const metrics = ctx.tracker.snapshot();
  const verification: VerifierVerdict = verifyAgentPatch({
    metrics,
    autonomyMode: ctx.params.autonomyMode,
    pendingDiffCount: state.pendingDiffs.length,
  });
  const outcome = formatCompletedRunOutcome({
    metrics,
    autonomyMode: ctx.params.autonomyMode,
    pendingDiffCount: state.pendingDiffs.length,
    verification,
  });
  emitTrace(ctx.deps, {
    type: "one_shot_verified",
    stepIndex: stepIdx,
    filesChanged: metrics.filesChanged,
  });
  return finishRun(
    ctx,
    state,
    buildLoopResult(state, {
      status: "completed",
      finalReply: `${summaryLead}\n\n${outcome}`,
    })
  );
}

export function tryCompleteOneShotVerifiedPass(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  signals: TurnExecutionSignals
): AgentRunResult | null {
  if (
    ctx.params.autonomyMode !== "auto" ||
    !signals.oneShotVerifiedPass ||
    signals.turnHadFailure ||
    (ctx.wantsMultiFileCreation && ctx.tracker.snapshot().filesChanged.length < 2) ||
    userExplicitlyRequestedExplanation(ctx.params.userGoal)
  ) {
    return null;
  }
  const summaryLead =
    signals.verifiedPatchSummaries.length > 0
      ? `Applied ${signals.verifiedPatchSummaries.join("; ")} and verified compile passed.`
      : "Applied patch and verified compile passed.";
  return buildVerifiedPassResult(ctx, state, stepIdx, summaryLead);
}

export async function runAutoVerifyAfterEdit(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  signals: TurnExecutionSignals
): Promise<{ result?: AgentRunResult; deferCompile?: boolean }> {
  const filesChangedSoFar = ctx.tracker.snapshot().filesChanged;
  if (
    ctx.params.autonomyMode === "auto" &&
    signals.hadSuccessfulEdit &&
    !signals.turnIncludedCompile &&
    !signals.verifiedInPatchTurn &&
    ctx.wantsMultiFileCreation &&
    filesChangedSoFar.length < 2 &&
    stepIdx < ctx.maxSteps - 1
  ) {
    state.messages.push({
      role: "user",
      content: `Saved ${filesChangedSoFar.join(", ")}. Continue creating/updating the remaining companion files (e.g. .h/.cpp and ${ctx.activeName}) before compiling.`,
    });
    return { deferCompile: true };
  }

  if (
    ctx.params.autonomyMode === "auto" &&
    signals.hadSuccessfulEdit &&
    !signals.turnIncludedCompile &&
    !signals.verifiedInPatchTurn &&
    !ctx.params.signal.aborted
  ) {
    const verifyStepId = `step-${stepIdx}-auto-verify-${state.steps.length + 1}`;
    const verifyStepRecord: AgentStepRecord = {
      id: verifyStepId,
      stepIndex: stepIdx,
      toolName: "compile_active_sketch",
      title: formatStepTitle("compile_active_sketch", {}, "running"),
      argsSummary: "{}",
      args: {},
      status: "running",
    };
    state.steps.push(verifyStepRecord);
    emitSteps(ctx, state);

    const verifyRes = await executeToolWithGuard(
      ctx.runTool,
      "compile_active_sketch",
      {},
      ctx.params.signal,
      getDefaultToolTimeoutMs("compile_active_sketch", ctx.params.toolTimeoutMs)
    );

    if (verifyRes.aborted || ctx.params.signal.aborted) {
      return {
        result: abortStep(ctx, state, verifyStepRecord, "compile_active_sketch", verifyRes.elapsedMs),
      };
    }

    applyToolResultToStep(verifyStepRecord, "compile_active_sketch", {}, verifyRes);
    const verifyEval = ctx.tracker.evaluateToolResult(
      "compile_active_sketch",
      {},
      verifyRes.success,
      verifyRes.output
    );
    if (verifyEval.productive) {
      signals.turnProductive = true;
    }

    emitSteps(ctx, state);
    emitTrace(ctx.deps, {
      type: "tool_step",
      stepIndex: stepIdx,
      stepId: verifyStepRecord.id,
      toolName: "compile_active_sketch",
      status: verifyStepRecord.status,
      elapsedMs: verifyStepRecord.elapsedMs,
      autoVerify: true,
      productive: verifyEval.productive,
      ...(verifyRes.timedOut ? { timedOut: true } : {}),
      ...(verifyStepRecord.error ? { error: verifyStepRecord.error } : {}),
    });

    const verifyEnvelope = buildToolResultEnvelope("compile_active_sketch", verifyRes);
    state.messages.push({
      role: "user",
      content: `[AUTO_VERIFY] compile_active_sketch result:\n${JSON.stringify(verifyEnvelope)}`,
    });

    await maybeEnrichCompileFailure(ctx, state, verifyRes);
    if (verifyRes.success && verifyRes.output?.success === true) {
      resetReasoningForRoutineTurn(state);
      if (
        ctx.isPreflightErrorFix &&
        !signals.turnHadFailure &&
        (!ctx.wantsMultiFileCreation || ctx.tracker.snapshot().filesChanged.length >= 2) &&
        !userExplicitlyRequestedExplanation(ctx.params.userGoal)
      ) {
        const files = ctx.tracker.snapshot().filesChanged;
        const summaryLead =
          signals.verifiedPatchSummaries.length > 0
            ? `Applied ${signals.verifiedPatchSummaries.join("; ")} and verified compile passed.`
            : files.length > 0
              ? `Updated ${files.join(", ")} and verified compile passed.`
              : "Verified compile passed.";
        return { result: buildVerifiedPassResult(ctx, state, stepIdx, summaryLead) };
      }
    } else {
      escalateReasoning(ctx, state, "compile_failed");
    }

    if (ctx.params.signal.aborted) {
      return { result: buildAbortedResult(ctx, state) };
    }

    const autoVerifyUnchangedStop = checkUnchangedDiagnosticsStop(ctx, state, stepIdx);
    if (autoVerifyUnchangedStop) {
      return { result: autoVerifyUnchangedStop };
    }
  }

  return {};
}
