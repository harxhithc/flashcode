// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type {
  AgentToolMessage,
  CompileStateSnapshot,
  ModelCapabilityProfile,
} from "../../ai.ts";
import { AgentProgressTracker } from "../../agentProgress/tracker.ts";
import { buildContinueContext } from "../../agentProgress/workingMemory.ts";
import { formatPreviousCompileStateContext } from "../../agentProgress/summaries.ts";
import { selectCompatibleToolsForCapability } from "../../providerAdapters/toolSelection.ts";
import {
  buildPlannerPlan,
  extractPlannerDiagnostics,
  formatPlannerPlan,
  isMultiFileCreationGoal,
} from "../../agentSubagents.ts";
import { isTauri } from "../../utils.ts";
import {
  computeContextBudgetChars,
  computeInlineCurrentCodeChars,
} from "../budget.ts";
import { buildAutonomousSystemPrompt } from "../prompts.ts";
import { executeToolWithGuard } from "../toolExecution.ts";
import {
  clampMaxAgentSteps,
  getConfiguredAutoApproveLibraries,
  getConfiguredMaxAgentSteps,
  getDefaultToolTimeoutMs,
  selectAgentToolNames,
} from "../toolPolicy.ts";
import { validateAgentTranscript } from "../transcript.ts";
import {
  buildConceptualSystemPrompt,
  buildConversationalSystemPrompt,
  isConceptualQuestion,
  isConversationalTurn,
} from "../turnHeuristics.ts";
import type {
  AgentRunResult,
  AgentRunnerDeps,
  AgentRunnerParams,
} from "../types.ts";
import {
  emitTrace,
  normalizeRepairKey,
  type BuildRepairContextFn,
  type CreateCheckpointFn,
  type PreparedRun,
  type RunContext,
  type RunModelFn,
  type RunState,
  type RunToolFn,
} from "./context.ts";

export async function prepareRun(
  params: AgentRunnerParams,
  deps: AgentRunnerDeps
): Promise<PreparedRun | AgentRunResult> {
  const maxSteps = clampMaxAgentSteps(params.maxSteps ?? getConfiguredMaxAgentSteps());
  const autoApproveLibraries =
    params.autoApproveLibraries ?? getConfiguredAutoApproveLibraries();
  const activeContextBudgetChars = computeContextBudgetChars(params.capability);
  const inTauri = deps.isTauriRuntime ? deps.isTauriRuntime() : isTauri();

  if (!inTauri) {
    return {
      status: "fallback_unavailable",
      finalReply:
        "Autonomous workspace tools require the FlashCode Desktop (Tauri) runtime.",
      steps: [],
      pendingDiffs: [],
      historyMessages: params.historyMessages ? [...params.historyMessages] : [],
    };
  }

  if (!params.sketchDir?.trim()) {
    return {
      status: "error",
      finalReply: "No active sketch directory is open. Save or open a sketch folder first.",
      error: "Missing active sketch directory.",
      steps: [],
      pendingDiffs: [],
      historyMessages: params.historyMessages ? [...params.historyMessages] : [],
    };
  }

  const createCheckpoint: CreateCheckpointFn =
    deps.createCheckpoint ??
    (async (dir, label) => {
      const gitMod = await import("../../git.ts");
      return gitMod.gitCreateCheckpoint(dir, label);
    });

  const buildRepairCtx: BuildRepairContextFn =
    deps.buildRepairContext ??
    (async (dir, fqbn, rawLogs, maxTokens) => {
      const aiMod = await import("../../ai.ts");
      return aiMod.buildRepairContext(dir, fqbn, rawLogs, maxTokens);
    });

  const hasAttachments =
    params.hasAttachments ??
    (Boolean(params.attachmentContext?.trim()) || Boolean(params.images?.length));
  const hasToolHistory = Boolean(
    params.historyMessages?.some(
      (m) => m.role === "tool" || (Array.isArray(m.toolCalls) && m.toolCalls.length > 0)
    )
  );
  const conversationalTurn =
    !params.resumeSummary &&
    isConversationalTurn(params.userGoal, {
      hasAttachments,
      hasImages: Boolean(params.images?.length),
      hasToolHistory,
    });
  const conceptualQuestion =
    !conversationalTurn &&
    !params.resumeSummary &&
    Boolean(params.capability?.smallModelMode) &&
    isConceptualQuestion(params.userGoal, {
      hasAttachments,
      hasImages: Boolean(params.images?.length),
      hasToolHistory,
    });
  const toolFreeFastPath = conversationalTurn || conceptualQuestion;
  const hasActivePort = Boolean(params.portName?.trim());
  const hasActiveBoard = Boolean(params.fqbn?.trim());
  const includeSerialByGoal =
    /\b(serial|monitor|uart|baud|boot|guru|panic|crash|runtime|watchdog|brownout)\b/i.test(
      params.userGoal
    );
  const wantsMultiFileCreation = isMultiFileCreationGoal(params.userGoal);
  const isPreflightErrorFix =
    !toolFreeFastPath &&
    !wantsMultiFileCreation &&
    params.autonomyMode !== "plan" &&
    params.userGoal.includes("## 1. Exact Diagnostics") &&
    (params.userGoal.includes("## 3.") ||
      params.userGoal.includes("Preflight declarations below are authoritative")) &&
    !params.userGoal.includes("(unresolved)");
  const baseAllowedTools = toolFreeFastPath
    ? []
    : selectAgentToolNames({
        smallModelMode: params.capability?.smallModelMode,
        hasAttachments,
        hasActivePort,
        hasActiveBoard,
        includeSerial: includeSerialByGoal,
        includeSpecializedTools: false,
        includeFileCreation: wantsMultiFileCreation,
        isPreflightErrorFix,
        autonomyMode: params.autonomyMode,
      });
  const allowedTools = toolFreeFastPath
    ? []
    : typeof params.capability?.maxTools === "number" && params.capability.maxTools > 0
      ? (selectCompatibleToolsForCapability(
          baseAllowedTools,
          params.capability as ModelCapabilityProfile
        ) ?? baseAllowedTools)
      : baseAllowedTools;
  const availableToolsSet = new Set(
    selectAgentToolNames({
      smallModelMode: params.capability?.smallModelMode,
      hasAttachments,
      hasActivePort,
      hasActiveBoard,
      includeSerial: true,
      includeSpecializedTools: true,
      autonomyMode: params.autonomyMode,
    })
  );

  emitTrace(deps, {
    type: "run_start",
    sketchDir: params.sketchDir,
    autonomyMode: params.autonomyMode,
    maxSteps,
    allowedToolsCount: allowedTools.length,
  });

  const callModel: RunModelFn =
    deps.callModel ??
    (async (msgs, sig, preferredProviderId, activeTools, preferredModel, turnOptions) => {
      const aiMod = await import("../../ai.ts");
      return aiMod.chatWithFlashTools(msgs, sig, {
        preferredProviderId,
        preferredModel,
        allowedTools: activeTools,
        ...(turnOptions?.maxTokens !== undefined ? { maxTokens: turnOptions.maxTokens } : {}),
        ...(turnOptions?.reasoningEffort !== undefined
          ? { reasoningEffort: turnOptions.reasoningEffort }
          : {}),
        ...(turnOptions?.thinkingMode !== undefined
          ? { thinkingMode: turnOptions.thinkingMode }
          : {}),
      });
    });
  let activeFqbnRef: string | null | undefined = params.fqbn;
  const runTool: RunToolFn =
    deps.runTool ??
    (async (name, args, sig) => {
      const aiMod = await import("../../ai.ts");
      return aiMod.executeAgentTool(name, args, params.sketchDir, activeFqbnRef, sig);
    });

  let workspaceFiles: string[] | undefined;
  if (!toolFreeFastPath && !isPreflightErrorFix && !deps.runTool && !params.signal.aborted) {
    try {
      const listed = await executeToolWithGuard(
        runTool,
        "list_workspace_files",
        {},
        params.signal,
        getDefaultToolTimeoutMs("list_workspace_files", params.toolTimeoutMs)
      );
      if (listed.success && Array.isArray(listed.output?.files)) {
        workspaceFiles = listed.output.files
          .filter((f): f is string => typeof f === "string")
          .sort((a, b) => a.localeCompare(b));
      }
    } catch {
      // Non-fatal workspace listing pre-seed failure
    }
  }

  const plannerDiagnostics = toolFreeFastPath ? [] : extractPlannerDiagnostics(params.userGoal);
  let previousCompileState: CompileStateSnapshot | null = null;
  if (!toolFreeFastPath && params.sketchDir?.trim()) {
    const loadCompileState =
      deps.loadCompileState ??
      (async (dir: string) => (await import("../../ai.ts")).getLastCompileState(dir));
    try {
      previousCompileState = await loadCompileState(params.sketchDir);
    } catch {
      previousCompileState = null;
    }
  }
  const tracker = new AgentProgressTracker();
  if (plannerDiagnostics.length > 0) {
    tracker.seedInitialDiagnostics(plannerDiagnostics);
  }
  const previousCompileMatchesTarget =
    previousCompileState &&
    (!params.fqbn || !previousCompileState.fqbn || previousCompileState.fqbn === params.fqbn);
  if (previousCompileState && previousCompileMatchesTarget) {
    tracker.seedPreviousCompileState({
      compileState: previousCompileState.success ? "passed" : "failed",
      diagnostics: previousCompileState.report.diagnostics.map((d) => {
        const column = d.column ? `:${d.column}` : "";
        return `${d.file || "sketch"}:${d.line || 0}${column}: ${d.severity}: ${d.message}`;
      }),
      stderr: previousCompileState.stderrTail,
    });
  }

  const initialHistory =
    params.resumeSummary && params.historyMessages?.length
      ? validateAgentTranscript(
          buildContinueContext({
            historyMessages: params.historyMessages,
            resumeSummary: params.resumeSummary,
          })
        )
      : params.historyMessages || [];

  const systemPrompt = conversationalTurn
    ? buildConversationalSystemPrompt()
    : conceptualQuestion
      ? buildConceptualSystemPrompt()
      : buildAutonomousSystemPrompt({
          sketchDir: params.sketchDir,
          activeFileName: params.activeFileName,
          fqbn: params.fqbn,
          boardName: params.boardName,
          portName: params.portName,
          maxSteps,
          autonomyMode: params.autonomyMode,
          workspaceFiles,
          attachmentContext: params.attachmentContext,
          smallModelMode: params.capability?.smallModelMode,
          supportsNativeTools: params.capability?.supportsNativeTools,
          allowedTools,
        });

  const activeName = params.activeFileName || "sketch.ino";
  const inlineCodeLimit = computeInlineCurrentCodeChars(params.capability);
  const currentCodeLineCount = params.currentCode
    ? params.currentCode.split(/\r?\n/).length
    : 0;
  const activeRangeMatch = params.userGoal.includes("## 2. Failing Source Range")
    ? new RegExp(
        `-\\s+\`?${activeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\`?\\s+\\(lines\\s+(\\d+)-(\\d+)\\)`,
        "i"
      ).exec(params.userGoal)
    : null;
  const preflightCoversFullActiveFile = Boolean(
    activeRangeMatch &&
      Number.parseInt(activeRangeMatch[1]!, 10) <= 1 &&
      Number.parseInt(activeRangeMatch[2]!, 10) >= currentCodeLineCount
  );
  const hasPartialPreflightRangeForActive = Boolean(
    activeRangeMatch && !preflightCoversFullActiveFile
  );

  // Phase 7 planner subagent: turn preflight diagnostics into an ordered plan.
  // Plan mode always shows it; auto/review show it for multi-file migrations.
  const plannerPlan = toolFreeFastPath
    ? null
    : buildPlannerPlan({
        userGoal: params.userGoal,
        diagnostics: plannerDiagnostics,
        activeFileName: params.activeFileName,
        workspaceFiles,
      });
  const systemPromptWithPlan =
    plannerPlan && (params.autonomyMode === "plan" || plannerPlan.multiFile)
      ? `${systemPrompt}\n\n${formatPlannerPlan(plannerPlan)}`
      : systemPrompt;
  const previousCompileContext = formatPreviousCompileStateContext(
    previousCompileState,
    params.fqbn
  );
  const systemPromptWithContext = previousCompileContext
    ? `${systemPromptWithPlan}\n\n${previousCompileContext}`
    : systemPromptWithPlan;
  const shouldInlineCurrentCode =
    !toolFreeFastPath &&
    Boolean(params.currentCode) &&
    params.currentCode!.length <= inlineCodeLimit &&
    !preflightCoversFullActiveFile &&
    (!/\.([ch]pp|ino|c|h):\d+/i.test(params.userGoal) ||
      params.userGoal.toLowerCase().includes(activeName.toLowerCase()));

  // Replace a narrow Failing Source Range block for activeName with the full file so lines aren't duplicated.
  let effectiveUserGoal = params.userGoal;
  if (shouldInlineCurrentCode && hasPartialPreflightRangeForActive) {
    const escapedActive = activeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    effectiveUserGoal = effectiveUserGoal
      .replace(
        new RegExp(
          `-\\s+\`?${escapedActive}\`?\\s+\\(lines\\s+\\d+-\\d+\\):\\n\`\`\`[^\\n]*\\n[\\s\\S]*?\`\`\`\\n?`,
          "i"
        ),
        ""
      )
      .replace(/## 2\. Failing Source Range\n+(?=## \d+[a-z]*\.|$)/i, "")
      .trim();
  }

  const userContent = shouldInlineCurrentCode
    ? `${effectiveUserGoal}\n\nActive editor buffer (${activeName}):\n\`\`\`cpp\n${params.currentCode}\n\`\`\``
    : effectiveUserGoal;

  const initialUserMessage: AgentToolMessage = {
    role: "user",
    content: userContent,
    ...(params.images && params.images.length > 0 ? { images: params.images } : {}),
  };

  const messages: AgentToolMessage[] = [
    { role: "system", content: systemPromptWithContext },
    ...initialHistory,
    initialUserMessage,
  ];

  const seenRepairContextKeys = new Set<string>();
  const preflightMarkerIdx = params.userGoal.indexOf("## 1. Exact Diagnostics");
  if (preflightMarkerIdx >= 0) {
    seenRepairContextKeys.add(normalizeRepairKey(params.userGoal.slice(preflightMarkerIdx)));
  }

  const ctx: RunContext = {
    params,
    deps,
    maxSteps,
    autoApproveLibraries,
    activeName,
    toolFreeFastPath,
    wantsMultiFileCreation,
    isPreflightErrorFix,
    allowedTools,
    availableToolsSet,
    tracker,
    plannerPlan,
    callModel,
    runTool,
    setActiveFqbn: (nextFqbn) => {
      activeFqbnRef = nextFqbn;
    },
    createCheckpoint,
    buildRepairCtx,
  };

  const state: RunState = {
    activeFqbn: params.fqbn,
    activeCapability: params.capability,
    activeContextBudgetChars,
    steps: [],
    pendingDiffs: [],
    messages,
    checkpointId: undefined,
    checkpointAttempted: false,
    reasoningEffort: "low",
    turnMaxTokens: conversationalTurn ? 192 : conceptualQuestion ? 512 : 2048,
    lastProviderName: undefined,
    lastProviderId: params.preferredProviderId,
    lastModel: params.preferredModel,
    lastAutoSwitchedFrom: undefined,
    stickyProviderId: params.preferredProviderId,
    stickyModel: params.preferredModel,
    hasUsage: false,
    totalUsage: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedTokens: undefined,
      cacheCreationTokens: undefined,
    },
    recordedCalls: [],
    cachedReadResults: new Map(),
    seenRepairContextKeys,
    forceActionOnlyNextTurn: false,
    correctiveInjectedForStreak: false,
    softSteerInjectedForStreak: false,
    forcedDirectiveInjected: false,
    multiFileStopNudged: false,
    planModeViolations: 0,
  };

  return { ctx, state };
}
