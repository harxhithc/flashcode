// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiTokenUsage } from "../../ai.ts";
import {
  buildCompactResumeSummary,
  formatActionableRunSummary,
} from "../../agentProgress/summaries.ts";
import { validateAgentTranscript } from "../transcript.ts";
import type { AgentRunResult, AgentStepRecord } from "../types.ts";
import { emitSteps, emitTrace, type RunContext, type RunState } from "./context.ts";

export function finishRun(
  ctx: RunContext,
  state: RunState,
  result: AgentRunResult
): AgentRunResult {
  const metrics = ctx.tracker.snapshot();
  const resumeSummary =
    result.resumeSummary ??
    buildCompactResumeSummary({
      userGoal: ctx.params.userGoal,
      metrics,
      autonomyMode: ctx.params.autonomyMode,
      pendingDiffCount: result.pendingDiffs.length,
    });
  const tokenUsage: AiTokenUsage | undefined = state.hasUsage
    ? {
        promptTokens: state.totalUsage.promptTokens,
        completionTokens: state.totalUsage.completionTokens,
        totalTokens: state.totalUsage.totalTokens,
        ...(state.totalUsage.cachedTokens !== undefined
          ? { cachedTokens: state.totalUsage.cachedTokens }
          : {}),
        ...(state.totalUsage.cacheCreationTokens !== undefined
          ? { cacheCreationTokens: state.totalUsage.cacheCreationTokens }
          : {}),
      }
    : undefined;
  const sanitizedResult: AgentRunResult = {
    ...result,
    providerId: result.providerId ?? state.lastProviderId,
    providerName: result.providerName ?? state.lastProviderName,
    model: result.model ?? state.lastModel,
    historyMessages: validateAgentTranscript(result.historyMessages),
    resumeSummary,
    progress: metrics,
    ...(tokenUsage ? { tokenUsage } : {}),
  };
  emitTrace(ctx.deps, {
    type: "run_finish",
    status: sanitizedResult.status,
    stepsCount: sanitizedResult.steps.length,
    providerName: sanitizedResult.providerName,
    model: sanitizedResult.model,
    noEvidenceStreak: metrics.noEvidenceStreak,
    repeatedSemanticCallCount: metrics.repeatedSemanticCallCount,
    unchangedDiagnosticCount: metrics.unchangedDiagnosticCount,
    filesChanged: metrics.filesChanged,
    compileState: metrics.compileState,
    ...(tokenUsage
      ? {
          promptTokens: tokenUsage.promptTokens,
          completionTokens: tokenUsage.completionTokens,
          ...(tokenUsage.cachedTokens !== undefined
            ? { cachedTokens: tokenUsage.cachedTokens }
            : {}),
        }
      : {}),
    ...(sanitizedResult.error ? { error: sanitizedResult.error } : {}),
  });
  return sanitizedResult;
}

export function buildLoopResult(
  state: RunState,
  extra: Omit<
    AgentRunResult,
    | "steps"
    | "providerName"
    | "model"
    | "autoSwitchedFrom"
    | "pendingDiffs"
    | "checkpointId"
    | "historyMessages"
  >
): AgentRunResult {
  return {
    steps: state.steps,
    providerName: state.lastProviderName,
    model: state.lastModel,
    ...(state.lastAutoSwitchedFrom ? { autoSwitchedFrom: state.lastAutoSwitchedFrom } : {}),
    pendingDiffs: state.pendingDiffs,
    checkpointId: state.checkpointId,
    historyMessages: state.messages.slice(1),
    ...extra,
  };
}

export function abortStep(
  ctx: RunContext,
  state: RunState,
  stepRecord: AgentStepRecord,
  toolName: string,
  elapsedMs?: number
): AgentRunResult {
  stepRecord.status = "aborted";
  stepRecord.title = `${toolName} (Aborted)`;
  if (elapsedMs !== undefined) stepRecord.elapsedMs = elapsedMs;
  emitSteps(ctx, state);
  return buildAbortedResult(ctx, state);
}

export function buildAbortedResult(ctx: RunContext, state: RunState): AgentRunResult {
  return finishRun(
    ctx,
    state,
    buildLoopResult(state, {
      status: "aborted",
      finalReply: "Agent stopped by user.",
    })
  );
}

export function buildNoProgressResult(
  ctx: RunContext,
  state: RunState,
  reason: "no_progress" | "unchanged_diagnostics"
): AgentRunResult {
  return finishRun(
    ctx,
    state,
    buildLoopResult(state, {
      status: "no_progress",
      finalReply: formatActionableRunSummary({
        reason,
        maxSteps: ctx.maxSteps,
        autonomyMode: ctx.params.autonomyMode,
        metrics: ctx.tracker.snapshot(),
        pendingDiffCount: state.pendingDiffs.length,
      }),
    })
  );
}

export function buildMaxStepsResult(ctx: RunContext, state: RunState): AgentRunResult {
  return finishRun(
    ctx,
    state,
    buildLoopResult(state, {
      status: "max_steps_reached",
      finalReply: formatActionableRunSummary({
        reason: "max_steps_reached",
        maxSteps: ctx.maxSteps,
        autonomyMode: ctx.params.autonomyMode,
        metrics: ctx.tracker.snapshot(),
        pendingDiffCount: state.pendingDiffs.length,
      }),
    })
  );
}
