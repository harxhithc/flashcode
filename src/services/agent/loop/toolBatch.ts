// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiToolCall } from "../../ai.ts";
import { ACTION_TOOLS } from "../../agentProgress/types.ts";
import { describeSemanticLookup } from "../../agentProgress/semanticLookup.ts";
import { buildToolResultEnvelope } from "../envelope.ts";
import {
  applyToolResultToStep,
  formatStepTitle,
  stableArgsKey,
  summarizeToolArgs,
} from "../formatting.ts";
import { executeToolWithGuard, type GuardedToolResult } from "../toolExecution.ts";
import {
  READ_ONLY_PARALLEL_TOOLS,
  getDefaultToolTimeoutMs,
} from "../toolPolicy.ts";
import { CACHEABLE_READ_TOOLS } from "../transcript.ts";
import type { AgentRunResult, AgentStepRecord } from "../types.ts";
import { emitSteps, emitTrace, type RunContext, type RunState } from "./context.ts";
import {
  checkUnchangedDiagnosticsStop,
  escalateReasoning,
  handleTurnProgressOutcome,
} from "./repair.ts";
import { buildAbortedResult, buildNoProgressResult } from "./summary.ts";

export function classifyDuplicateCall(
  ctx: RunContext,
  state: RunState,
  visibleUncompactedCallIds: Set<string>,
  toolName: string,
  args: Record<string, unknown>
): "none" | "exact" | "semantic" {
  if (!READ_ONLY_PARALLEL_TOOLS.has(toolName)) return "none";
  const callKey = `${toolName}:${stableArgsKey(args)}`;
  const currentEditVersion = ctx.tracker.editVersion;
  const matchingExact = state.recordedCalls.filter((entry) => entry.callKey === callKey);
  if (matchingExact.length > 0) {
    const latest = matchingExact[matchingExact.length - 1]!;
    if (
      latest.editVersion === currentEditVersion &&
      (visibleUncompactedCallIds.has(latest.callId) || !latest.productive)
    ) {
      return "exact";
    }
    return "none";
  }

  if (!ctx.tracker.isSemanticRepeat(toolName, args)) {
    return "none";
  }
  const desc = describeSemanticLookup(toolName, args);
  if (!desc) return "none";
  const exactSemKey = `${desc.baseKey}::${desc.scope}`;
  const allSemKey = `${desc.baseKey}::all`;
  const semPrefix = `${desc.baseKey}::`;
  const matchingSem = state.recordedCalls.filter(
    (entry) =>
      entry.semanticKey !== null &&
      (entry.semanticKey === exactSemKey ||
        entry.semanticKey === allSemKey ||
        (desc.scope === "all" && entry.semanticKey.startsWith(semPrefix)))
  );
  if (matchingSem.length === 0) {
    return "semantic";
  }
  const hasActiveSem = matchingSem.some(
    (entry) =>
      entry.editVersion === currentEditVersion &&
      (visibleUncompactedCallIds.has(entry.callId) || !entry.productive)
  );
  return hasActiveSem ? "semantic" : "none";
}

export async function executeReadAwareTool(
  ctx: RunContext,
  state: RunState,
  toolName: string,
  effectiveArgs: Record<string, unknown>,
  rawArgs: Record<string, unknown>
): Promise<{ toolRes: GuardedToolResult; cacheRestored: boolean }> {
  const callKey = `${toolName}:${stableArgsKey(rawArgs)}`;
  if (CACHEABLE_READ_TOOLS.has(toolName)) {
    const cached = state.cachedReadResults.get(callKey);
    if (cached && cached.editVersion === ctx.tracker.editVersion) {
      return {
        toolRes: {
          ...cached.toolRes,
          elapsedMs: 0,
        },
        cacheRestored: true,
      };
    }
  }
  const toolRes = await executeToolWithGuard(
    ctx.runTool,
    toolName,
    effectiveArgs,
    ctx.params.signal,
    getDefaultToolTimeoutMs(toolName, ctx.params.toolTimeoutMs)
  );
  return { toolRes, cacheRestored: false };
}

export function recordExecutedCall(
  state: RunState,
  tcId: string,
  toolName: string,
  rawArgs: Record<string, unknown>,
  toolRes: GuardedToolResult,
  callEditVersion: number,
  productive: boolean,
  cacheRestored: boolean
): void {
  if (!READ_ONLY_PARALLEL_TOOLS.has(toolName)) return;
  const callKey = `${toolName}:${stableArgsKey(rawArgs)}`;
  const desc = describeSemanticLookup(toolName, rawArgs);
  const semanticKey = desc ? `${desc.baseKey}::${desc.scope}` : null;
  const wasProductive = productive || cacheRestored;
  state.recordedCalls.push({
    callId: tcId,
    callKey,
    semanticKey,
    editVersion: callEditVersion,
    productive: wasProductive,
  });
  if (
    !cacheRestored &&
    wasProductive &&
    CACHEABLE_READ_TOOLS.has(toolName) &&
    toolRes.success &&
    !toolRes.aborted &&
    !toolRes.timedOut
  ) {
    state.cachedReadResults.set(callKey, {
      editVersion: callEditVersion,
      toolRes,
    });
  }
}

export function enforceActionOnlyGate(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  toolCalls: AiToolCall[]
): { enforceActionOnlyThisTurn: boolean; earlyResult?: AgentRunResult } {
  const enforceActionOnlyThisTurn = state.forceActionOnlyNextTurn;
  if (!enforceActionOnlyThisTurn) {
    return { enforceActionOnlyThisTurn: false };
  }
  const hasActionTool = toolCalls.some((tc) => ACTION_TOOLS.has(tc.name));
  if (!hasActionTool) {
    for (const tc of toolCalls) {
      const args = tc.arguments || {};
      const stepId = `step-${stepIdx}-${tc.id || state.steps.length + 1}`;
      const blockedRecord: AgentStepRecord = {
        id: stepId,
        stepIndex: stepIdx,
        toolName: tc.name,
        title: `Blocked ${tc.name} (loop breaker)`,
        argsSummary: summarizeToolArgs(args),
        args,
        status: "failed",
        error: "Loop breaker: search blocked after repeated turns without new evidence.",
      };
      state.steps.push(blockedRecord);
      state.messages.push({
        role: "tool",
        toolCallId: tc.id,
        toolName: tc.name,
        content: JSON.stringify(
          buildToolResultEnvelope(tc.name, {
            toolName: tc.name,
            success: false,
            output: {},
            error:
              "Loop breaker stopped the run because no patch, compile, or answer was produced after repeated turns without new evidence.",
            elapsedMs: 0,
          })
        ),
      });
    }
    emitSteps(ctx, state);
    emitTrace(ctx.deps, {
      type: "loop_breaker",
      stepIndex: stepIdx,
      action: "stop_no_progress",
      noEvidenceStreak: ctx.tracker.noEvidenceStreak,
      repeatedSemanticCallCount: ctx.tracker.repeatedSemanticCallCount,
      unchangedDiagnosticCount: ctx.tracker.unchangedDiagnosticCount,
    });
    return {
      enforceActionOnlyThisTurn: true,
      earlyResult: buildNoProgressResult(ctx, state, "no_progress"),
    };
  }
  state.forceActionOnlyNextTurn = false;
  state.forcedDirectiveInjected = false;
  return { enforceActionOnlyThisTurn: true };
}

export function canRunParallelReadOnlyBatch(
  ctx: RunContext,
  state: RunState,
  visibleUncompactedCallIds: Set<string>,
  enforceActionOnlyThisTurn: boolean,
  toolCalls: AiToolCall[]
): boolean {
  if (enforceActionOnlyThisTurn || toolCalls.length <= 1 || ctx.params.signal.aborted) {
    return false;
  }
  const batchKeys = new Set<string>();
  for (const tc of toolCalls) {
    if (!READ_ONLY_PARALLEL_TOOLS.has(tc.name)) return false;
    const args = tc.arguments || {};
    const key = `${tc.name}:${stableArgsKey(args)}`;
    if (
      batchKeys.has(key) ||
      classifyDuplicateCall(ctx, state, visibleUncompactedCallIds, tc.name, args) !== "none"
    ) {
      return false;
    }
    batchKeys.add(key);
  }
  return true;
}

export async function executeParallelReadOnlyBatch(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  toolCalls: AiToolCall[]
): Promise<AgentRunResult | null> {
  const parallelRecords: Array<{
    tc: AiToolCall;
    args: Record<string, unknown>;
    stepRecord: AgentStepRecord;
  }> = [];

  for (const tc of toolCalls) {
    const args = tc.arguments || {};
    ctx.tracker.recordSemanticCall(tc.name, args);
    const stepId = `step-${stepIdx}-${tc.id || state.steps.length + 1}`;
    const stepRecord: AgentStepRecord = {
      id: stepId,
      stepIndex: stepIdx,
      toolName: tc.name,
      title: formatStepTitle(tc.name, args, "running"),
      argsSummary: summarizeToolArgs(args),
      args,
      status: "running",
    };
    state.steps.push(stepRecord);
    parallelRecords.push({ tc, args, stepRecord });
  }
  emitSteps(ctx, state);

  const parallelEditVersion = ctx.tracker.editVersion;
  const parallelResults = await Promise.all(
    parallelRecords.map(({ tc, args }) => executeReadAwareTool(ctx, state, tc.name, args, args))
  );

  if (ctx.params.signal.aborted || parallelResults.some((r) => r.toolRes.aborted)) {
    for (let i = 0; i < parallelRecords.length; i++) {
      const { tc, stepRecord } = parallelRecords[i]!;
      const res = parallelResults[i]!.toolRes;
      stepRecord.status = "aborted";
      stepRecord.title = `${tc.name} (Aborted)`;
      stepRecord.elapsedMs = res.elapsedMs;
    }
    emitSteps(ctx, state);
    return buildAbortedResult(ctx, state);
  }

  let turnProductive = false;
  for (let i = 0; i < parallelRecords.length; i++) {
    const { tc, args, stepRecord } = parallelRecords[i]!;
    const { toolRes, cacheRestored } = parallelResults[i]!;
    applyToolResultToStep(stepRecord, tc.name, args, toolRes);
    const evalRes = ctx.tracker.evaluateToolResult(
      tc.name,
      args,
      toolRes.success,
      toolRes.output
    );
    recordExecutedCall(
      state,
      tc.id,
      tc.name,
      args,
      toolRes,
      parallelEditVersion,
      evalRes.productive,
      cacheRestored
    );
    if (evalRes.productive) {
      turnProductive = true;
    }
    emitTrace(ctx.deps, {
      type: "tool_step",
      stepIndex: stepIdx,
      stepId: stepRecord.id,
      toolName: tc.name,
      status: stepRecord.status,
      elapsedMs: stepRecord.elapsedMs,
      productive: evalRes.productive,
      ...(evalRes.addedEvidenceKeys.length > 0
        ? { addedEvidenceCount: evalRes.addedEvidenceKeys.length }
        : {}),
      ...(stepRecord.error ? { error: stepRecord.error } : {}),
    });
    state.messages.push({
      role: "tool",
      toolCallId: tc.id,
      toolName: tc.name,
      content: JSON.stringify(buildToolResultEnvelope(tc.name, toolRes)),
    });
  }
  emitSteps(ctx, state);

  if (!turnProductive) {
    escalateReasoning(ctx, state, "diagnosis_miss");
  }

  const unchangedStop = checkUnchangedDiagnosticsStop(ctx, state, stepIdx);
  if (unchangedStop) return unchangedStop;

  handleTurnProgressOutcome(ctx, state, stepIdx, turnProductive);
  return null;
}
