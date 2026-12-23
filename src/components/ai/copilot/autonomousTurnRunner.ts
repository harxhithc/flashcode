import {
  appendAgentTraceEvent,
  getModelCapabilityProfile,
  type AIConfigResponse,
  type AgentToolMessage,
  type ModelCapabilityProfile,
} from "../../../services/ai";
import { runAutonomousAgentLoop } from "../../../services/agent/loop/index";
import type { AgentRunnerParams, AgentStepRecord } from "../../../services/agent/types";
import type { AiChatImage, AutonomyMode, ProcessedAttachment } from "../../../services/attachments/limits";
import type { ThinkingPreference } from "../../../services/settingsStore";
import {
  buildTraceEventPayload,
  mergeLocalCapabilityOverride,
} from "../../../services/ui/copilotStreamReducer";
import type { BoardInfo } from "../../../services/hardware";
import { createStreamingThinkParser } from "../agentResponseParser";
import type { AgentAction, AgentMessageMeta } from "../types";
import type { CopilotContextAccessors, CopilotEditCallbacks } from "./useAgentChat";

export interface ActiveRunTrace {
  runId: string;
  sketchDir: string;
  step: number;
  provider?: string | undefined;
  model?: string | undefined;
}

export interface RunAutonomousTurnDeps
  extends CopilotContextAccessors,
    Pick<CopilotEditCallbacks, "openCodeDiffReview"> {
  config: () => AIConfigResponse | null;
  activeProvider: () => AIConfigResponse["providers"][string] | null;
  resolvedLocalModel: () => string | null;
  resolvedLocalCapabilities: () => Partial<ModelCapabilityProfile> | null;
  refreshResolvedLocalModel: (
    provOverride?: { id?: string; baseUrl?: string; selectedModel?: string } | null
  ) => Promise<string | null>;
  thinkingMode: () => ThinkingPreference;
  sessionDocs: () => ProcessedAttachment[];
  sketchDir: () => string | undefined;
  activeFileName: () => string | undefined;
  getReviewCodeDiffEnabled: () => boolean;
  setStreamNotice: (val: string | null) => void;
  onSwitchBoard?:
    | ((fqbnHint: string, opts?: { skipPrewarm?: boolean; openDrawerOnMiss?: boolean }) => BoardInfo | null)
    | undefined;
  setAgentMessageMeta: (
    updater: (prev: Record<string, AgentMessageMeta>) => Record<string, AgentMessageMeta>
  ) => void;
  scrollToBottom: (behavior?: ScrollBehavior, force?: boolean) => void;
  upsertMessageAction: (msgId: string, action: AgentAction) => void;
  waitForStepApproval: (step: AgentStepRecord) => Promise<boolean>;
  setActiveRunTrace: (trace: ActiveRunTrace | null) => void;
  getActiveRunTrace: () => ActiveRunTrace | null;
  clearAbortController: () => void;
}

export async function executeAutonomousTurnImpl(
  deps: RunAutonomousTurnDeps,
  opts: {
    flashMsgId: string;
    userGoal: string;
    mode: AutonomyMode;
    controller: AbortController;
    sketchDirOverride?: string;
    activeFileNameOverride?: string;
    attachmentContext?: string;
    images?: AiChatImage[];
    historyMessages?: AgentToolMessage[];
    resumeSummary?: string;
    preferredProviderId?: string;
    preferredModel?: string;
  }
) {
  const stagedActions: {
    actionId: string;
    diff: { path: string; originalContent: string; newContent: string; summary: string };
  }[] = [];
  const pendingFileEdits: Promise<void>[] = [];
  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const traceSketchDir = opts.sketchDirOverride?.trim() || deps.sketchDir()?.trim() || "";
  const effectiveActiveFile = opts.activeFileNameOverride?.trim() || deps.activeFileName();
  const preferredProvider = opts.preferredProviderId
    ? deps.config()?.providers[opts.preferredProviderId]
    : undefined;
  const activeProvId = opts.preferredProviderId || deps.config()?.activeProviderId || "";
  const activeBaseUrl = preferredProvider?.baseUrl || deps.activeProvider()?.baseUrl || "";
  let activeModelName =
    opts.preferredModel ||
    preferredProvider?.selectedModel ||
    deps.activeProvider()?.selectedModel ||
    "";
  if (activeProvId === "lmstudio" && (!activeModelName || activeModelName === "local-model")) {
    const resolved =
      deps.resolvedLocalModel() ||
      (await deps.refreshResolvedLocalModel({
        id: activeProvId,
        baseUrl: activeBaseUrl,
        selectedModel: activeModelName || "local-model",
      }));
    if (resolved) activeModelName = resolved;
  }
  const baseCapability =
    activeProvId && activeModelName
      ? getModelCapabilityProfile(activeProvId, activeModelName, activeBaseUrl)
      : undefined;
  const capability = mergeLocalCapabilityOverride(
    baseCapability as unknown as Record<string, unknown> | undefined,
    activeProvId === "lmstudio"
      ? (deps.resolvedLocalCapabilities() as Record<string, unknown> | null)
      : null
  ) as unknown as ModelCapabilityProfile | undefined;

  deps.setActiveRunTrace(
    traceSketchDir
      ? {
          runId,
          sketchDir: traceSketchDir,
          step: 1,
          provider: activeProvId || undefined,
          model: activeModelName || undefined,
        }
      : null
  );

  let loopResult;
  try {
    const runnerParams: AgentRunnerParams = {
      userGoal: opts.userGoal,
      sketchDir: traceSketchDir,
      activeFileName: effectiveActiveFile,
      currentCode: deps.currentCode(),
      fqbn: deps.selectedBoard()?.fqbn,
      boardName: deps.selectedBoard()?.name,
      portName: deps.selectedPort()?.port_name,
      autonomyMode: opts.mode,
      thinkingPreference: capability?.supportsThinkingToggle ? deps.thinkingMode() : "auto",
      attachmentContext: opts.attachmentContext,
      hasAttachments:
        Boolean(opts.attachmentContext?.trim()) ||
        Boolean(opts.images?.length) ||
        deps.sessionDocs().length > 0,
      capability,
      images: opts.images,
      historyMessages: opts.historyMessages,
      resumeSummary: opts.resumeSummary,
      preferredProviderId: opts.preferredProviderId,
      preferredModel: opts.preferredModel,
      signal: opts.controller.signal,
    };
    loopResult = await runAutonomousAgentLoop(runnerParams, {
      onStepUpdate: (updatedSteps) => {
        const trace = deps.getActiveRunTrace();
        if (trace && updatedSteps.length > 0) {
          const latestStep = updatedSteps[updatedSteps.length - 1];
          if (latestStep) trace.step = latestStep.stepIndex;
        }
        deps.setStreamNotice(null);
        deps.setChatMessages((prev) =>
          prev.map((m) =>
            m.id === opts.flashMsgId ? { ...m, text: "", steps: updatedSteps } : m
          )
        );
        setTimeout(() => deps.scrollToBottom("auto", false), 20);
      },
      onApplyEdit: (editedPath, newContent, summary) => {
        const applyFileEdit = deps.getApplyFileEdit();
        if (applyFileEdit) {
          pendingFileEdits.push(
            Promise.resolve(
              applyFileEdit(editedPath, newContent, summary || `Updated ${editedPath}`)
            )
          );
        } else {
          const activeName = effectiveActiveFile || "sketch.ino";
          if (
            editedPath === activeName ||
            editedPath.endsWith(`/${activeName}`) ||
            activeName.endsWith(`/${editedPath}`)
          ) {
            deps.onApplyCode(newContent, summary || `Updated ${editedPath}`);
          }
        }
      },
      onBoardSwitch: (board) => {
        deps.onSwitchBoard?.(board.fqbn, { skipPrewarm: true, openDrawerOnMiss: false });
      },
      onStageDiff: (diff) => {
        const actionId = `act-stage-${Date.now()}-${stagedActions.length + 1}`;
        stagedActions.push({ actionId, diff });
        deps.upsertMessageAction(opts.flashMsgId, {
          id: actionId,
          type: "edit_code",
          status: "running",
          label: `Review proposed ${diff.path}`,
          filePath: diff.path,
          previousCode: diff.originalContent,
          appliedCode: diff.newContent,
        });
      },
      onTraceEvent: (ev) => {
        if (!traceSketchDir) return;
        void appendAgentTraceEvent(
          traceSketchDir,
          buildTraceEventPayload(runId, ev) as unknown as Parameters<
            typeof appendAgentTraceEvent
          >[1]
        );
      },
      requestLibraryApproval: deps.waitForStepApproval,
      requestHardwareApproval: deps.waitForStepApproval,
    });
    await Promise.allSettled(pendingFileEdits);
  } finally {
    deps.setActiveRunTrace(null);
  }

  deps.clearAbortController();
  deps.setAgentMessageMeta((prev) => ({
    ...prev,
    [opts.flashMsgId]: {
      historyMessages: loopResult.historyMessages,
      ...(loopResult.resumeSummary ? { resumeSummary: loopResult.resumeSummary } : {}),
      runStatus: loopResult.status,
      ...(loopResult.providerId ? { providerId: loopResult.providerId } : {}),
      ...(loopResult.model ? { model: loopResult.model } : {}),
    },
  }));
  deps.setChatMessages((prev) =>
    prev.map((m) => {
      if (m.id !== opts.flashMsgId) return m;
      let fallbackReasoning = "";
      if (!m.reasoningText?.trim() && /<think>/i.test(loopResult.finalReply)) {
        const p = createStreamingThinkParser();
        const a = p.push(loopResult.finalReply);
        const b = p.flush();
        fallbackReasoning = `${a.reasoningDelta}${b.reasoningDelta}`.trim();
      }
      return {
        ...m,
        text: loopResult.finalReply,
        ...(fallbackReasoning ? { reasoningText: fallbackReasoning } : {}),
        steps: loopResult.steps,
        ...(loopResult.tokenUsage ? { tokenUsage: loopResult.tokenUsage } : {}),
        checkpointId: loopResult.checkpointId,
        providerName: loopResult.providerName,
        model: loopResult.model,
        autoSwitchedFrom: loopResult.autoSwitchedFrom,
        isQuotaExceeded: loopResult.isQuotaExceeded,
        isStreaming: false,
      };
    })
  );
  setTimeout(() => deps.scrollToBottom("smooth", true), 40);

  if (opts.mode === "review" && stagedActions.length > 0 && deps.getReviewCodeDiffEnabled()) {
    const first = stagedActions[0]!;
    deps.openCodeDiffReview(
      opts.flashMsgId,
      first.actionId,
      first.diff.originalContent,
      first.diff.newContent,
      first.diff.summary || `Proposed edits to ${first.diff.path}`,
      {
        userGoal: opts.userGoal,
        attachmentContext: opts.attachmentContext ?? "",
        shouldFlash: false,
      },
      first.diff.path
    );
  }
}
