// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage, AiToolCall, AiToolChatResult } from "../../ai.ts";
import {
  formatActionableRunSummary,
  formatCompletedRunOutcome,
} from "../../agentProgress/summaries.ts";
import { verifyAgentPatch, type VerifierVerdict } from "../../agentSubagents.ts";
import { getModelCapabilityProfile } from "../../providerAdapters/capabilities.ts";
import {
  computeContextBudgetChars,
  fitMessagesToRequestBudget,
} from "../budget.ts";
import {
  compactMessagesForModel,
  isCompactedToolContent,
  validateAgentTranscript,
} from "../transcript.ts";
import type { AgentRunResult, AgentTurnCallOptions } from "../types.ts";
import { extractInlineXmlToolCalls } from "../xmlToolCalls.ts";
import { emitTrace, type RunContext, type RunState } from "./context.ts";
import { buildAbortedResult, buildLoopResult, finishRun } from "./summary.ts";

export interface PreparedTurnRequest {
  preparedMessages: AgentToolMessage[];
  turnRequestMaxTokens: number;
  visibleUncompactedCallIds: Set<string>;
}

export function prepareTurnRequest(
  ctx: RunContext,
  state: RunState
): PreparedTurnRequest {
  const contextCompactedMessages = validateAgentTranscript(
    compactMessagesForModel(state.messages, state.activeContextBudgetChars)
  );
  const fittedRequest = fitMessagesToRequestBudget({
    capability: state.activeCapability,
    messages: contextCompactedMessages,
    maxTokens: state.turnMaxTokens,
    enableTools: !ctx.toolFreeFastPath && Boolean(state.activeCapability?.supportsNativeTools),
    allowedTools: ctx.allowedTools,
  });
  const preparedMessages = fittedRequest.messages;
  const turnRequestMaxTokens = fittedRequest.maxTokens;
  const visibleUncompactedCallIds = new Set<string>();
  for (const pm of preparedMessages) {
    if (pm.role === "tool" && pm.toolCallId && !isCompactedToolContent(pm.content)) {
      visibleUncompactedCallIds.add(pm.toolCallId);
    }
  }
  return { preparedMessages, turnRequestMaxTokens, visibleUncompactedCallIds };
}

export function buildTurnCallOptions(
  ctx: RunContext,
  state: RunState,
  turnRequestMaxTokens: number
): AgentTurnCallOptions {
  if (ctx.toolFreeFastPath) {
    const fastMode: "off" | "medium" = ctx.params.thinkingPreference === "on" ? "medium" : "off";
    return {
      maxTokens: turnRequestMaxTokens,
      thinkingMode: fastMode,
      ...(fastMode !== "off" ? { reasoningEffort: "medium" as const } : {}),
    };
  }
  if (ctx.params.thinkingPreference === "off") {
    return {
      maxTokens: turnRequestMaxTokens,
      thinkingMode: "off",
    };
  }
  if (ctx.params.thinkingPreference === "on") {
    const escalatedMode: "medium" | "high" = state.reasoningEffort === "high" ? "high" : "medium";
    return {
      maxTokens: turnRequestMaxTokens,
      reasoningEffort: escalatedMode,
      thinkingMode: escalatedMode,
    };
  }
  return {
    maxTokens: turnRequestMaxTokens,
    reasoningEffort: state.reasoningEffort,
  };
}

export interface ModelTurnOutcome {
  modelRes: AiToolChatResult;
  toolCalls: AiToolCall[];
  earlyResult?: AgentRunResult;
}

export async function runModelTurn(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  prepared: PreparedTurnRequest
): Promise<ModelTurnOutcome> {
  const turnOptions = buildTurnCallOptions(ctx, state, prepared.turnRequestMaxTokens);

  const turnStartedAt = Date.now();
  const modelRes = await ctx.callModel(
    prepared.preparedMessages,
    ctx.params.signal,
    state.stickyProviderId,
    ctx.allowedTools,
    state.stickyModel,
    turnOptions
  );
  const turnElapsedMs = Math.max(0, Date.now() - turnStartedAt);

  if (modelRes.providerName) state.lastProviderName = modelRes.providerName;
  if (modelRes.model) state.lastModel = modelRes.model;
  if (modelRes.providerId) {
    state.lastProviderId = modelRes.providerId;
    state.stickyProviderId = modelRes.providerId;
    state.stickyModel = modelRes.model;
  }
  if (modelRes.autoSwitchedFrom) {
    state.lastAutoSwitchedFrom = modelRes.autoSwitchedFrom;
    if (modelRes.providerId && modelRes.model) {
      const switchedCap = getModelCapabilityProfile(modelRes.providerId, modelRes.model);
      state.activeCapability = switchedCap;
      state.activeContextBudgetChars = computeContextBudgetChars(switchedCap);
    }
    emitTrace(ctx.deps, {
      type: "failover",
      stepIndex: stepIdx,
      from: modelRes.autoSwitchedFrom,
      providerName: modelRes.providerName,
      model: modelRes.model,
    });
  }
  if (modelRes.usage) {
    state.hasUsage = true;
    state.totalUsage.promptTokens += modelRes.usage.promptTokens || 0;
    state.totalUsage.completionTokens += modelRes.usage.completionTokens || 0;
    state.totalUsage.totalTokens += modelRes.usage.totalTokens || 0;
    if (modelRes.usage.cachedTokens !== undefined) {
      state.totalUsage.cachedTokens =
        (state.totalUsage.cachedTokens ?? 0) + modelRes.usage.cachedTokens;
    }
    if (modelRes.usage.cacheCreationTokens !== undefined) {
      state.totalUsage.cacheCreationTokens =
        (state.totalUsage.cacheCreationTokens ?? 0) + modelRes.usage.cacheCreationTokens;
    }
  }
  emitTrace(ctx.deps, {
    type: "model_turn",
    stepIndex: stepIdx,
    providerName: state.lastProviderName,
    model: state.lastModel,
    ttftMs: typeof modelRes.ttftMs === "number" ? modelRes.ttftMs : turnElapsedMs,
    totalMs: typeof modelRes.totalMs === "number" ? modelRes.totalMs : turnElapsedMs,
    thinkingMode: turnOptions.thinkingMode ?? state.reasoningEffort,
    ...(modelRes.usage ?? {}),
  });

  if (ctx.params.signal.aborted) {
    return { modelRes, toolCalls: [], earlyResult: buildAbortedResult(ctx, state) };
  }

  if (modelRes.blockedByPolicy) {
    const blocker = modelRes.error || "Blocked by Enterprise Air-Gapped Policy.";
    return {
      modelRes,
      toolCalls: [],
      earlyResult: finishRun(
        ctx,
        state,
        buildLoopResult(state, {
          status: "blocked_by_policy",
          finalReply: formatActionableRunSummary({
            reason: "blocked_by_policy",
            blocker,
            autonomyMode: ctx.params.autonomyMode,
            metrics: ctx.tracker.snapshot(),
            pendingDiffCount: state.pendingDiffs.length,
          }),
          error: modelRes.error,
        })
      ),
    };
  }

  if (!modelRes.ok) {
    const blocker = modelRes.error || "AI request failed.";
    return {
      modelRes,
      toolCalls: [],
      earlyResult: finishRun(
        ctx,
        state,
        buildLoopResult(state, {
          status: "error",
          finalReply: formatActionableRunSummary({
            reason: "error",
            blocker,
            autonomyMode: ctx.params.autonomyMode,
            metrics: ctx.tracker.snapshot(),
            pendingDiffCount: state.pendingDiffs.length,
          }),
          error: modelRes.error,
          isQuotaExceeded: modelRes.isQuotaExceeded,
        })
      ),
    };
  }

  const nativeToolCalls: AiToolCall[] = modelRes.toolCalls || [];
  const toolCalls: AiToolCall[] =
    nativeToolCalls.length > 0
      ? nativeToolCalls
      : extractInlineXmlToolCalls(modelRes.reply || "", stepIdx);

  return { modelRes, toolCalls };
}

export function handleNoToolCallsResponse(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  modelRes: AiToolChatResult
): AgentRunResult | "continue" {
  const cleanedFinal = (modelRes.reply || "")
    .replace(/<flash_action\b[^>]*>[\s\S]*?<\/flash_action>/gi, "")
    .replace(/<flash_action\b[^>]*\/?>/gi, "")
    .trim();
  const metrics = ctx.tracker.snapshot();
  if (
    ctx.wantsMultiFileCreation &&
    ctx.params.autonomyMode === "auto" &&
    metrics.filesChanged.length < 2 &&
    !state.multiFileStopNudged &&
    stepIdx < ctx.maxSteps
  ) {
    state.multiFileStopNudged = true;
    state.messages.push({
      role: "assistant",
      content: modelRes.reply || "",
    });
    state.messages.push({
      role: "user",
      content:
        metrics.filesChanged.length === 0
          ? `You described the files in text without actually creating them. Call \`propose_file_edit\` (or \`apply_patch\`) to create the separate \`.h\`/\`.cpp\` files in the same sketch folder and update \`${ctx.activeName}\`, then call \`compile_active_sketch\`.`
          : `Only 1 file (${metrics.filesChanged.join(", ")}) has been created/updated so far. Create/update the remaining companion file(s) in the same sketch folder with \`propose_file_edit\` (or \`apply_patch\`) and update \`${ctx.activeName}\`, then run \`compile_active_sketch\`.`,
    });
    return "continue";
  }
  const hasOutcome =
    metrics.filesChanged.length > 0 ||
    metrics.compileState !== "not_run" ||
    state.pendingDiffs.length > 0;
  // Phase 7 verifier subagent: independently confirm the patch/compile result.
  const verification: VerifierVerdict = verifyAgentPatch({
    metrics,
    autonomyMode: ctx.params.autonomyMode,
    pendingDiffCount: state.pendingDiffs.length,
  });
  const outcome =
    hasOutcome && !cleanedFinal.includes("**Outcome**")
      ? formatCompletedRunOutcome({
          metrics,
          autonomyMode: ctx.params.autonomyMode,
          pendingDiffCount: state.pendingDiffs.length,
          verification,
        })
      : "";
  const finalReply = [cleanedFinal, outcome].filter(Boolean).join("\n\n") || "Completed.";
  return finishRun(
    ctx,
    state,
    buildLoopResult(state, {
      status: "completed",
      finalReply,
    })
  );
}
