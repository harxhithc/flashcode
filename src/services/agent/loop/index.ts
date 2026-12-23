// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type {
  AgentRunResult,
  AgentRunnerDeps,
  AgentRunnerParams,
} from "../types.ts";
import {
  escalateReasoning,
  handleTurnProgressOutcome,
  maybeEnrichCompileFailure,
  runAutoVerifyAfterEdit,
  tryCompleteOneShotVerifiedPass,
} from "./repair.ts";
import { prepareRun } from "./setup.ts";
import { buildAbortedResult, buildMaxStepsResult } from "./summary.ts";
import {
  canRunParallelReadOnlyBatch,
  enforceActionOnlyGate,
  executeParallelReadOnlyBatch,
} from "./toolBatch.ts";
import { executeSequentialToolCalls } from "./toolSequential.ts";
import {
  handleNoToolCallsResponse,
  prepareTurnRequest,
  runModelTurn,
} from "./turn.ts";

export async function runAutonomousAgentLoop(
  params: AgentRunnerParams,
  deps: AgentRunnerDeps = {}
): Promise<AgentRunResult> {
  const preparedRun = await prepareRun(params, deps);
  if ("status" in preparedRun) {
    return preparedRun;
  }
  const { ctx, state } = preparedRun;

  for (let stepIdx = 1; stepIdx <= ctx.maxSteps; stepIdx++) {
    if (ctx.params.signal.aborted) {
      return buildAbortedResult(ctx, state);
    }

    const preparedTurn = prepareTurnRequest(ctx, state);
    const turnOutcome = await runModelTurn(ctx, state, stepIdx, preparedTurn);
    if (turnOutcome.earlyResult) {
      return turnOutcome.earlyResult;
    }

    const { modelRes, toolCalls } = turnOutcome;
    if (toolCalls.length === 0) {
      const done = handleNoToolCallsResponse(ctx, state, stepIdx, modelRes);
      if (done === "continue") {
        continue;
      }
      return done;
    }

    state.messages.push({
      role: "assistant",
      content: modelRes.reply || "",
      toolCalls,
    });

    const gate = enforceActionOnlyGate(ctx, state, stepIdx, toolCalls);
    if (gate.earlyResult) {
      return gate.earlyResult;
    }

    if (
      canRunParallelReadOnlyBatch(
        ctx,
        state,
        preparedTurn.visibleUncompactedCallIds,
        gate.enforceActionOnlyThisTurn,
        toolCalls
      )
    ) {
      const parallelStop = await executeParallelReadOnlyBatch(ctx, state, stepIdx, toolCalls);
      if (parallelStop) return parallelStop;
      continue;
    }

    const { signals, earlyResult } = await executeSequentialToolCalls(
      ctx,
      state,
      stepIdx,
      toolCalls,
      preparedTurn.visibleUncompactedCallIds,
      gate.enforceActionOnlyThisTurn
    );
    if (earlyResult) {
      return earlyResult;
    }

    if (signals.compileFailureToEnrich && !ctx.params.signal.aborted) {
      escalateReasoning(ctx, state, "compile_failed");
      await maybeEnrichCompileFailure(ctx, state, signals.compileFailureToEnrich);
    }

    if (ctx.params.signal.aborted) {
      return buildAbortedResult(ctx, state);
    }

    const oneShotResult = tryCompleteOneShotVerifiedPass(ctx, state, stepIdx, signals);
    if (oneShotResult) {
      return oneShotResult;
    }

    const autoVerify = await runAutoVerifyAfterEdit(ctx, state, stepIdx, signals);
    if (autoVerify.result) {
      return autoVerify.result;
    }
    if (autoVerify.deferCompile) {
      continue;
    }

    if (!signals.turnProductive) {
      escalateReasoning(ctx, state, "diagnosis_miss");
    }

    handleTurnProgressOutcome(ctx, state, stepIdx, signals.turnProductive);
  }

  return buildMaxStepsResult(ctx, state);
}
