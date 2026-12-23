// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiToolCall } from "../../ai.ts";
import { buildToolResultEnvelope } from "../envelope.ts";
import {
  applyToolResultToStep,
  formatStepTitle,
  summarizeToolArgs,
} from "../formatting.ts";
import type { AgentRunResult, AgentStepRecord } from "../types.ts";
import {
  emitSteps,
  emitTrace,
  type RunContext,
  type RunState,
  type TurnExecutionSignals,
} from "./context.ts";
import {
  checkUnchangedDiagnosticsStop,
  escalateReasoning,
  resetReasoningForRoutineTurn,
} from "./repair.ts";
import { abortStep, buildAbortedResult } from "./summary.ts";
import { executeReadAwareTool, recordExecutedCall } from "./toolBatch.ts";
import { runSequentialToolGuards } from "./toolGuards.ts";

export async function executeSequentialToolCalls(
  ctx: RunContext,
  state: RunState,
  stepIdx: number,
  toolCalls: AiToolCall[],
  visibleUncompactedCallIds: Set<string>,
  enforceActionOnlyThisTurn: boolean
): Promise<{ signals: TurnExecutionSignals; earlyResult?: AgentRunResult }> {
  const signals: TurnExecutionSignals = {
    hadSuccessfulEdit: false,
    verifiedInPatchTurn: false,
    oneShotVerifiedPass: false,
    turnHadFailure: false,
    turnProductive: false,
    verifiedPatchSummaries: [],
    compileFailureToEnrich: undefined,
    turnIncludedCompile: toolCalls.some((tc) => tc.name === "compile_active_sketch"),
  };

  for (const tc of toolCalls) {
    const stepId = `step-${stepIdx}-${tc.id || state.steps.length + 1}`;
    const args = tc.arguments || {};

    if (ctx.params.signal.aborted) {
      state.steps.push({
        id: stepId,
        stepIndex: stepIdx,
        toolName: tc.name,
        title: `${tc.name} (Aborted)`,
        argsSummary: summarizeToolArgs(args),
        args,
        status: "aborted",
      });
      emitSteps(ctx, state);
      return { signals, earlyResult: buildAbortedResult(ctx, state) };
    }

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
    emitSteps(ctx, state);

    const guard = await runSequentialToolGuards(
      ctx,
      state,
      stepIdx,
      tc,
      args,
      stepRecord,
      visibleUncompactedCallIds,
      enforceActionOnlyThisTurn
    );
    if (guard.earlyResult) {
      return { signals, earlyResult: guard.earlyResult };
    }
    if (guard.skip) {
      continue;
    }

    // 3. Execute sandboxed tool with timeout + cancellation guard
    const isEditTool = tc.name === "propose_file_edit" || tc.name === "apply_patch";
    if (isEditTool && ctx.params.autonomyMode === "auto" && !state.checkpointAttempted) {
      state.checkpointAttempted = true;
      try {
        const cp = await ctx.createCheckpoint(ctx.params.sketchDir, "autonomous-agent-turn");
        if (cp) {
          state.checkpointId = cp;
        }
      } catch {
        // Non-fatal if workspace is not a Git repository
      }
      if (ctx.params.signal.aborted) {
        return { signals, earlyResult: abortStep(ctx, state, stepRecord, tc.name) };
      }
    }

    const editToolCountInTurn = toolCalls.filter(
      (t) => t.name === "apply_patch" || t.name === "propose_file_edit"
    ).length;
    const defaultSingleFileVerify =
      ctx.isPreflightErrorFix &&
      tc.name === "apply_patch" &&
      ctx.params.autonomyMode === "auto" &&
      !ctx.wantsMultiFileCreation &&
      editToolCountInTurn === 1 &&
      args.verify === undefined;
    const effectiveArgs = isEditTool
      ? {
          ...args,
          auto_apply: ctx.params.autonomyMode === "auto",
          ...(defaultSingleFileVerify ? { verify: true } : {}),
        }
      : tc.name === "search_and_install_library"
        ? { ...args, confirmed: true }
        : args;

    const seqEditVersion = ctx.tracker.editVersion;
    const { toolRes, cacheRestored } = await executeReadAwareTool(
      ctx,
      state,
      tc.name,
      effectiveArgs,
      args
    );

    if (toolRes.aborted || ctx.params.signal.aborted) {
      return {
        signals,
        earlyResult: abortStep(ctx, state, stepRecord, tc.name, toolRes.elapsedMs),
      };
    }

    applyToolResultToStep(stepRecord, tc.name, args, toolRes);
    if (!toolRes.success) {
      signals.turnHadFailure = true;
    }

    const verifObj =
      toolRes.output?.verification && typeof toolRes.output.verification === "object"
        ? (toolRes.output.verification as Record<string, unknown>)
        : null;

    if (isEditTool && toolRes.success) {
      const isDryRun = toolRes.output?.dryRun === true;
      const isNoOp = toolRes.output?.noOp === true || toolRes.output?.changed === false;
      if (verifObj?.compiled === true) {
        signals.verifiedInPatchTurn = true;
        if (verifObj.success === true) {
          resetReasoningForRoutineTurn(state);
          if (
            tc.name === "apply_patch" &&
            (args.verify === true || defaultSingleFileVerify) &&
            toolRes.output?.applied === true
          ) {
            signals.oneShotVerifiedPass = true;
            const patchSummary = String(toolRes.output?.summary || args.summary || "").trim();
            if (patchSummary) signals.verifiedPatchSummaries.push(patchSummary);
          }
        } else {
          signals.turnHadFailure = true;
        }
      }
      if (!isDryRun && !isNoOp) {
        signals.hadSuccessfulEdit = true;
        const filePath = String(toolRes.output?.path || args.path || "");
        const newContent = String(toolRes.output?.newContent || args.new_content || "");
        const originalContent = String(toolRes.output?.originalContent || "");
        const summary = String(toolRes.output?.summary || args.summary || "");
        const patchSummary = String(toolRes.output?.summary || args.summary || "").trim();
        if (patchSummary && !signals.verifiedPatchSummaries.includes(patchSummary)) {
          signals.verifiedPatchSummaries.push(patchSummary);
        }
        if (toolRes.output?.applied) {
          ctx.deps.onApplyEdit?.(filePath, newContent, summary);
        } else {
          const diffPayload = { path: filePath, originalContent, newContent, summary };
          state.pendingDiffs.push(diffPayload);
          ctx.deps.onStageDiff?.(diffPayload);
        }
      }
    } else if (isEditTool && !toolRes.success) {
      escalateReasoning(ctx, state, "diagnosis_miss");
    }

    if (tc.name === "compile_active_sketch" && toolRes.success) {
      if (toolRes.output?.success === true) {
        resetReasoningForRoutineTurn(state);
      } else {
        signals.turnHadFailure = true;
      }
    }

    if (
      tc.name === "set_target_board" &&
      toolRes.success &&
      toolRes.output?.switched === true &&
      typeof toolRes.output?.fqbn === "string"
    ) {
      const nextFqbn = toolRes.output.fqbn;
      state.activeFqbn = nextFqbn;
      ctx.setActiveFqbn(nextFqbn);
      ctx.deps.onBoardSwitch?.({
        fqbn: nextFqbn,
        name: String(toolRes.output.name || nextFqbn),
        ...(typeof toolRes.output.architecture === "string"
          ? { architecture: toolRes.output.architecture }
          : {}),
      });
      signals.turnProductive = true;
    }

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
      seqEditVersion,
      evalRes.productive,
      cacheRestored
    );
    if (evalRes.productive) {
      signals.turnProductive = true;
    }

    emitSteps(ctx, state);
    emitTrace(ctx.deps, {
      type: "tool_step",
      stepIndex: stepIdx,
      stepId: stepRecord.id,
      toolName: tc.name,
      status: stepRecord.status,
      elapsedMs: stepRecord.elapsedMs,
      productive: evalRes.productive,
      ...(toolRes.timedOut ? { timedOut: true } : {}),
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

    const verifFailed =
      isEditTool &&
      toolRes.success &&
      verifObj?.compiled === true &&
      verifObj.success === false;
    if (
      (tc.name === "compile_active_sketch" && toolRes.success && toolRes.output?.success === false) ||
      verifFailed
    ) {
      signals.compileFailureToEnrich = toolRes;
    }

    const seqUnchangedStop = checkUnchangedDiagnosticsStop(ctx, state, stepIdx);
    if (seqUnchangedStop) {
      return { signals, earlyResult: seqUnchangedStop };
    }
  }

  return { signals };
}
