// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type {
  AgentToolMessage,
  AiTokenUsage,
  AiToolChatResult,
  CompileStateSnapshot,
  ModelCapabilityProfile,
  RepairContext,
  ToolExecutionResult,
} from "../ai.ts";
import type { AiChatImage, AutonomyMode } from "../attachments/limits.ts";
import type { AgentProgressMetrics } from "../agentProgress/types.ts";
import type { ThinkingPreference } from "../settingsStore.ts";

export type AgentStepStatus =
  | "running"
  | "success"
  | "failed"
  | "awaiting_approval"
  | "denied"
  | "aborted";

export interface LibraryMatchSummary {
  name: string;
  author?: string;
  latestVersion?: string;
  isInstalled?: boolean;
  sentence?: string;
}

export interface AgentStepRecord {
  id: string;
  stepIndex: number;
  toolName: string;
  title: string;
  argsSummary: string;
  args: Record<string, unknown>;
  status: AgentStepStatus;
  elapsedMs?: number;
  outputPreview?: string;
  error?: string;
  requiresLibraryApproval?: {
    libraryName: string;
    matches: LibraryMatchSummary[];
  };
  requiresHardwareApproval?: {
    action: string;
    reason: string;
  };
}

export interface PendingDiffPayload {
  path: string;
  originalContent: string;
  newContent: string;
  summary: string;
}

export interface AgentRunResult {
  status:
    | "completed"
    | "aborted"
    | "max_steps_reached"
    | "no_progress"
    | "blocked_by_policy"
    | "fallback_unavailable"
    | "error";
  finalReply: string;
  steps: AgentStepRecord[];
  providerId?: string | undefined;
  providerName?: string | undefined;
  model?: string | undefined;
  error?: string | undefined;
  isQuotaExceeded?: boolean | undefined;
  autoSwitchedFrom?: string | undefined;
  pendingDiffs: PendingDiffPayload[];
  checkpointId?: string | undefined;
  historyMessages: AgentToolMessage[];
  resumeSummary?: string | undefined;
  progress?: AgentProgressMetrics | undefined;
  tokenUsage?: AiTokenUsage | undefined;
}

export interface AgentRunnerParams {
  userGoal: string;
  sketchDir: string;
  activeFileName?: string | undefined;
  currentCode?: string | undefined;
  fqbn?: string | null | undefined;
  boardName?: string | null | undefined;
  portName?: string | null | undefined;
  autonomyMode: AutonomyMode;
  maxSteps?: number | undefined;
  autoApproveLibraries?: boolean | undefined;
  attachmentContext?: string | undefined;
  /** Whether any attachment/datasheet is active in this session. */
  hasAttachments?: boolean | undefined;
  /** Capability profile of the active model, used to tune prompt and context budget. */
  capability?:
    | (Pick<
        ModelCapabilityProfile,
        | "supportsNativeTools"
        | "contextWindow"
        | "maxOutputTokens"
        | "smallModelMode"
        | "rateLimitProfile"
      > &
        Partial<ModelCapabilityProfile>)
    | undefined;
  /** Vision payloads for the initial user turn only (never re-attached per tool step). */
  images?: AiChatImage[] | undefined;
  historyMessages?: AgentToolMessage[] | undefined;
  /** Compact summary from a previous run; when set, Continue resumes from summary + relevant tail. */
  resumeSummary?: string | undefined;
  /** Provider/model used by the previous run so Continue stays on the same one when possible. */
  preferredProviderId?: string | undefined;
  preferredModel?: string | undefined;
  /** Optional per-tool timeout override (global ms or per-tool map) for reliability and tests. */
  toolTimeoutMs?: number | Partial<Record<string, number>> | undefined;
  /** User-selected thinking mode preference (`auto | off | on`). */
  thinkingPreference?: ThinkingPreference | undefined;
  signal: AbortSignal;
}

export interface AgentTurnCallOptions {
  maxTokens?: number | undefined;
  reasoningEffort?: "low" | "medium" | "high" | undefined;
  thinkingMode?: "off" | "low" | "medium" | "high" | undefined;
}

export interface AgentRunnerDeps {
  callModel?: (
    messages: AgentToolMessage[],
    signal: AbortSignal,
    preferredProviderId?: string,
    allowedTools?: string[],
    preferredModel?: string,
    turnOptions?: AgentTurnCallOptions
  ) => Promise<AiToolChatResult>;
  runTool?: (
    toolName: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ) => Promise<ToolExecutionResult>;
  requestLibraryApproval?: (step: AgentStepRecord) => Promise<boolean>;
  requestHardwareApproval?: (step: AgentStepRecord) => Promise<boolean>;
  onApplyEdit?: (path: string, newContent: string, summary: string) => void;
  onBoardSwitch?: (board: { fqbn: string; name: string; architecture?: string }) => void;
  onStageDiff?: (diff: PendingDiffPayload) => void;
  onStepUpdate?: (steps: AgentStepRecord[]) => void;
  isTauriRuntime?: () => boolean;
  createCheckpoint?: (sketchDir: string, label: string) => Promise<string | null>;
  buildRepairContext?: (
    sketchDir: string,
    fqbn: string | null | undefined,
    rawLogs: string,
    maxTokens?: number
  ) => Promise<RepairContext | null>;
  /** Loads the persisted last-compile state for a workspace (cross-run memory). */
  loadCompileState?: (sketchDir: string) => Promise<CompileStateSnapshot | null>;
  onTraceEvent?: (event: Record<string, unknown>) => void;
}
