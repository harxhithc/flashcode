// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type {
  AgentToolMessage,
  AiToolChatResult,
  RepairContext,
  ToolExecutionResult,
} from "../../ai.ts";
import type { AgentProgressTracker } from "../../agentProgress/tracker.ts";
import type { PlannerPlan } from "../../agentSubagents.ts";
import type { GuardedToolResult } from "../toolExecution.ts";
import type {
  AgentRunnerDeps,
  AgentRunnerParams,
  AgentStepRecord,
  AgentTurnCallOptions,
  PendingDiffPayload,
} from "../types.ts";

export interface TotalTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number | undefined;
  cacheCreationTokens: number | undefined;
}

export interface RecordedCallEntry {
  callId: string;
  callKey: string;
  semanticKey: string | null;
  editVersion: number;
  productive: boolean;
}

export interface CachedReadEntry {
  editVersion: number;
  toolRes: GuardedToolResult;
}

export type RunModelFn = (
  messages: AgentToolMessage[],
  signal: AbortSignal,
  preferredProviderId?: string,
  allowedTools?: string[],
  preferredModel?: string,
  turnOptions?: AgentTurnCallOptions
) => Promise<AiToolChatResult>;

export type RunToolFn = (
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal
) => Promise<ToolExecutionResult>;

export type CreateCheckpointFn = (
  sketchDir: string,
  label: string
) => Promise<string | null>;

export type BuildRepairContextFn = (
  sketchDir: string,
  fqbn: string | null | undefined,
  rawLogs: string,
  maxTokens?: number
) => Promise<RepairContext | null>;

export interface RunContext {
  readonly params: AgentRunnerParams;
  readonly deps: AgentRunnerDeps;
  readonly maxSteps: number;
  readonly autoApproveLibraries: boolean;
  readonly activeName: string;
  readonly toolFreeFastPath: boolean;
  readonly wantsMultiFileCreation: boolean;
  readonly isPreflightErrorFix: boolean;
  readonly allowedTools: string[];
  readonly availableToolsSet: Set<string>;
  readonly tracker: AgentProgressTracker;
  readonly plannerPlan: PlannerPlan | null;
  readonly callModel: RunModelFn;
  readonly runTool: RunToolFn;
  readonly setActiveFqbn: (fqbn: string | null | undefined) => void;
  readonly createCheckpoint: CreateCheckpointFn;
  readonly buildRepairCtx: BuildRepairContextFn;
}

export interface RunState {
  activeFqbn: string | null | undefined;
  activeCapability: AgentRunnerParams["capability"];
  activeContextBudgetChars: number;
  steps: AgentStepRecord[];
  pendingDiffs: PendingDiffPayload[];
  messages: AgentToolMessage[];
  checkpointId: string | undefined;
  checkpointAttempted: boolean;
  reasoningEffort: "low" | "medium" | "high";
  turnMaxTokens: number;
  lastProviderName: string | undefined;
  lastProviderId: string | undefined;
  lastModel: string | undefined;
  lastAutoSwitchedFrom: string | undefined;
  stickyProviderId: string | undefined;
  stickyModel: string | undefined;
  hasUsage: boolean;
  totalUsage: TotalTokenUsage;
  recordedCalls: RecordedCallEntry[];
  cachedReadResults: Map<string, CachedReadEntry>;
  seenRepairContextKeys: Set<string>;
  forceActionOnlyNextTurn: boolean;
  correctiveInjectedForStreak: boolean;
  softSteerInjectedForStreak: boolean;
  forcedDirectiveInjected: boolean;
  multiFileStopNudged: boolean;
  planModeViolations: number;
}

export interface PreparedRun {
  ctx: RunContext;
  state: RunState;
}

export interface TurnExecutionSignals {
  hadSuccessfulEdit: boolean;
  verifiedInPatchTurn: boolean;
  oneShotVerifiedPass: boolean;
  turnHadFailure: boolean;
  turnProductive: boolean;
  verifiedPatchSummaries: string[];
  compileFailureToEnrich: ToolExecutionResult | undefined;
  turnIncludedCompile: boolean;
}

export function emitSteps(ctx: RunContext, state: RunState): void {
  ctx.deps.onStepUpdate?.(state.steps.map((s) => ({ ...s })));
}

export function emitTrace(
  deps: AgentRunnerDeps,
  event: Record<string, unknown>
): void {
  deps.onTraceEvent?.({
    timestamp: Date.now(),
    ...event,
  });
}

export function normalizeRepairKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}
