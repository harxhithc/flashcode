// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiToolCall } from "../../ai.ts";
import { ACTION_TOOLS } from "../../agentProgress/types.ts";
import { formatActionableRunSummary } from "../../agentProgress/summaries.ts";
import { formatPlannerPlan } from "../../agentSubagents.ts";
import { buildToolResultEnvelope } from "../envelope.ts";
import { formatStepTitle } from "../formatting.ts";
import { executeToolWithGuard } from "../toolExecution.ts";
import {
  HARDWARE_RESTRICTED_TOOLS,
  PLAN_MODE_TOOL_SET,
  READ_ONLY_PARALLEL_TOOLS,
  getDefaultToolTimeoutMs,
} from "../toolPolicy.ts";
import type {
  AgentRunResult,
  AgentStepRecord,
  LibraryMatchSummary,
} from "../types.ts";
import { emitSteps, emitTrace, type RunContext, type RunState } from "./context.ts";
import { abortStep, buildAbortedResult, buildLoopResult, finishRun } from "./summary.ts";
import { classifyDuplicateCall } from "./toolBatch.ts";

export interface GuardCheckOutcome {
  skip: boolean;
  earlyResult?: AgentRunResult;
}

function pushToolErrorMessage(
  state: RunState,
  tc: AiToolCall,
  error: string
): void {
  state.messages.push({
    role: "tool",
    toolCallId: tc.id,
    toolName: tc.name,
    content: JSON.stringify(
      buildToolResultEnvelope(tc.name, {
        toolName: tc.name,
        success: false,
        output: {},
        error,
        elapsedMs: 0,
      })
    ),
  });
}

export async function runSequentialToolGuards(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  tc: AiToolCall,
  args: Record<string, unknown>,
  stepRecord: AgentStepRecord,
  visibleUncompactedCallIds: Set<string>,
  enforceActionOnlyThisTurn: boolean
): Promise<GuardCheckOutcome> {
  if (enforceActionOnlyThisTurn && !ACTION_TOOLS.has(tc.name)) {
    stepRecord.status = "failed";
    stepRecord.error = "Loop breaker: lookup skipped on forced-action turn.";
    stepRecord.title = `Skipped ${tc.name} (forced-action turn)`;
    emitSteps(ctx, state);
    pushToolErrorMessage(
      state,
      tc,
      "Loop breaker: only patch, compile, or user response allowed on this turn."
    );
    return { skip: true };
  }

  if (ctx.params.autonomyMode === "plan" && !PLAN_MODE_TOOL_SET.has(tc.name)) {
    state.planModeViolations += 1;
    const reason = `Plan mode is read-only; '${tc.name}' is disabled. Inspect with read-only tools and reply with the ordered plan.`;
    stepRecord.status = "failed";
    stepRecord.error = reason;
    stepRecord.title = `Blocked in Plan mode: ${tc.name}`;
    emitSteps(ctx, state);
    pushToolErrorMessage(state, tc, reason);
    if (state.planModeViolations >= 2) {
      return {
        skip: true,
        earlyResult: finishRun(
          ctx,
          state,
          buildLoopResult(state, {
            status: "blocked_by_policy",
            finalReply: `${formatActionableRunSummary({
              reason: "blocked_by_policy",
              autonomyMode: ctx.params.autonomyMode,
              metrics: ctx.tracker.snapshot(),
              pendingDiffCount: state.pendingDiffs.length,
              blocker: reason,
            })}${ctx.plannerPlan ? `\n\n${formatPlannerPlan(ctx.plannerPlan)}` : ""}`,
          })
        ),
      };
    }
    return { skip: true };
  }

  if (
    (tc.name === "query_attachment_chunks" || tc.name === "read_serial_snapshot") &&
    !ctx.availableToolsSet.has(tc.name)
  ) {
    const reason =
      tc.name === "query_attachment_chunks"
        ? "Tool 'query_attachment_chunks' is unavailable because no attachment is attached."
        : "Tool 'read_serial_snapshot' is unavailable because no active board and serial port are selected.";
    stepRecord.status = "failed";
    stepRecord.error = reason;
    stepRecord.title = `Unavailable: ${tc.name}`;
    emitSteps(ctx, state);
    pushToolErrorMessage(state, tc, reason);
    return { skip: true };
  }

  // 0. Compaction-aware duplicate & semantic lookup guardrail
  if (READ_ONLY_PARALLEL_TOOLS.has(tc.name)) {
    const repeatKind = classifyDuplicateCall(ctx, state, visibleUncompactedCallIds, tc.name, args);
    if (repeatKind === "exact") {
      stepRecord.status = "failed";
      stepRecord.error = "Duplicate tool call skipped.";
      stepRecord.title = `Skipped duplicate ${tc.name} call`;
      emitSteps(ctx, state);
      emitTrace(ctx.deps, {
        type: "tool_step",
        stepIndex: stepIdx,
        stepId: stepRecord.id,
        toolName: tc.name,
        status: stepRecord.status,
        error: stepRecord.error,
      });
      pushToolErrorMessage(
        state,
        tc,
        `Duplicate ${tc.name} call with identical arguments. This exact lookup already ran. Use different arguments, a different tool (find_symbol / find_files / library_api / library_migration), or finish with the information you already have.`
      );
      return { skip: true };
    }

    if (repeatKind === "semantic") {
      ctx.tracker.recordSemanticRepeatSkipped();
      stepRecord.status = "failed";
      stepRecord.error = "Semantic duplicate lookup skipped.";
      stepRecord.title = `Skipped redundant ${tc.name} call`;
      emitSteps(ctx, state);
      emitTrace(ctx.deps, {
        type: "tool_step",
        stepIndex: stepIdx,
        stepId: stepRecord.id,
        toolName: tc.name,
        status: stepRecord.status,
        error: stepRecord.error,
      });
      pushToolErrorMessage(
        state,
        tc,
        `Redundant ${tc.name} call: a semantically equivalent lookup already ran in this scope. Apply a patch, compile, or widen scope instead of rephrasing the search.`
      );
      return { skip: true };
    }
    ctx.tracker.recordSemanticCall(tc.name, args);
  }

  // 1. Hardware safety guardrail
  if (HARDWARE_RESTRICTED_TOOLS.has(tc.name)) {
    stepRecord.status = "awaiting_approval";
    stepRecord.requiresHardwareApproval = {
      action: tc.name,
      reason:
        "Firmware upload and DTR/RTS board resets require explicit one-click user confirmation.",
    };
    stepRecord.title = `Confirm hardware action: ${tc.name}`;
    emitSteps(ctx, state);

    const approved = ctx.deps.requestHardwareApproval
      ? await ctx.deps.requestHardwareApproval(stepRecord)
      : false;

    if (!approved || ctx.params.signal.aborted) {
      stepRecord.status = ctx.params.signal.aborted ? "aborted" : "denied";
      stepRecord.title = `${tc.name} (${stepRecord.status === "aborted" ? "Aborted" : "Denied by user"})`;
      emitSteps(ctx, state);
      emitTrace(ctx.deps, {
        type: "tool_step",
        stepIndex: stepIdx,
        stepId: stepRecord.id,
        toolName: tc.name,
        status: stepRecord.status,
      });
      pushToolErrorMessage(
        state,
        tc,
        "Hardware safety guardrail: user did not approve firmware upload or board reset."
      );
      if (ctx.params.signal.aborted) {
        return { skip: true, earlyResult: buildAbortedResult(ctx, state) };
      }
      return { skip: true };
    }
  }

  // 2. Library install confirmation guardrail
  if (tc.name === "search_and_install_library" && !ctx.autoApproveLibraries) {
    const previewRes = await executeToolWithGuard(
      ctx.runTool,
      "search_and_install_library",
      { ...args, confirmed: false },
      ctx.params.signal,
      getDefaultToolTimeoutMs("search_and_install_library", ctx.params.toolTimeoutMs)
    );
    if (previewRes.aborted || ctx.params.signal.aborted) {
      return { skip: true, earlyResult: abortStep(ctx, state, stepRecord, tc.name) };
    }
    const matches = Array.isArray(previewRes.output?.matches)
      ? (previewRes.output.matches as LibraryMatchSummary[])
      : [];
    const libraryName = String(args.library_name || "");

    stepRecord.status = "awaiting_approval";
    stepRecord.requiresLibraryApproval = { libraryName, matches };
    stepRecord.title = formatStepTitle(tc.name, args, "awaiting_approval");
    emitSteps(ctx, state);

    const approved = ctx.deps.requestLibraryApproval
      ? await ctx.deps.requestLibraryApproval(stepRecord)
      : false;

    if (!approved || ctx.params.signal.aborted) {
      stepRecord.status = ctx.params.signal.aborted ? "aborted" : "denied";
      stepRecord.title = formatStepTitle(tc.name, args, stepRecord.status);
      emitSteps(ctx, state);
      emitTrace(ctx.deps, {
        type: "tool_step",
        stepIndex: stepIdx,
        stepId: stepRecord.id,
        toolName: tc.name,
        status: stepRecord.status,
      });
      pushToolErrorMessage(
        state,
        tc,
        `User declined installing library '${libraryName}'.`
      );
      if (ctx.params.signal.aborted) {
        return { skip: true, earlyResult: buildAbortedResult(ctx, state) };
      }
      return { skip: true };
    }
  }

  return { skip: false };
}
