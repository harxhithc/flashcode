import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import {
  appendAgentTraceEvent,
  saveAIProvider,
  setActiveAIProvider,
  type AIConfigResponse,
  type ModelCapabilityProfile,
} from "../../../services/ai";
import type { AgentStepRecord } from "../../../services/agent/types";
import {
  normalizeAutonomyMode,
  type AiChatImage,
  type AutonomyMode,
  type ProcessedAttachment,
} from "../../../services/attachments/limits";
import { gitRestoreCheckpoint } from "../../../services/git";
import { listenEvent } from "../../../services/ipc.ts";
import {
  SETTINGS_KEYS,
  getStringSetting,
  normalizeThinkingPreference,
  setStringSetting,
  type ThinkingPreference,
} from "../../../services/settingsStore";
import type { BoardInfo } from "../../../services/hardware";
import { getErrorMessage, isTauri } from "../../../services/utils";
import {
  finalizeStreamingErrorMessages,
  formatRetryStatusNotice,
  reduceAiStreamDelta,
  stopStreamingFlags,
  type AiRetryStatusPayload,
  type AiStreamDeltaPayload,
} from "../../../services/ui/copilotStreamReducer";
import { createStreamingThinkParser } from "../agentResponseParser";
import type { AgentAction, AgentMessageMeta, ChatMessage } from "../types";
import { executeAutonomousTurnImpl, type ActiveRunTrace } from "./autonomousTurnRunner";
import {
  runAutoFixErrorOrchestrator,
  runSendMessageOrchestrator,
  type SendMessageOptions,
} from "./sendMessageOrchestrator";

export interface CopilotContextAccessors {
  currentCode: () => string | undefined;
  selectedBoard: () => { name?: string; fqbn?: string } | null | undefined;
  selectedPort: () => { port_name?: string } | null | undefined;
  onApplyCode: (newCode: string, reason?: string) => void;
  getApplyFileEdit: () =>
    | ((filePath: string, newCode: string, reason?: string) => Promise<void> | void)
    | undefined;
  setChatMessages: (updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
}

export interface CopilotFollowUpVerify {
  userGoal: string;
  attachmentContext: string;
  shouldFlash: boolean;
}

export interface CopilotEditCallbacks {
  runVerifyAndHealLoop: (params: CopilotFollowUpVerify & {
    msgId: string;
    editActionId?: string | undefined;
    initialCode?: string | undefined;
    requestedBoardFqbn?: string | null | undefined;
    signal?: AbortSignal | undefined;
  }) => Promise<void>;
  openCodeDiffReview: (
    targetMsgId: string,
    actionId: string,
    originalCode: string,
    proposedCode: string,
    reason: string,
    followUp?: CopilotFollowUpVerify,
    filePath?: string
  ) => void;
}

export interface UseAgentChatOptions extends CopilotContextAccessors, CopilotEditCallbacks {
  config: () => AIConfigResponse | null;
  activeProvider: () => AIConfigResponse["providers"][string] | null;
  resolvedLocalModel: () => string | null;
  resolvedLocalCapabilities: () => Partial<ModelCapabilityProfile> | null;
  refreshResolvedLocalModel: (
    provOverride?: { id?: string; baseUrl?: string; selectedModel?: string } | null
  ) => Promise<string | null>;
  refreshConfig: () => Promise<void>;
  activeSupportsThinkingToggle: () => boolean;
  isSmallModelMode: () => boolean;
  canUseAutoHeal: () => boolean;
  chatMessages: () => ChatMessage[];
  agentMessageMeta: () => Record<string, AgentMessageMeta>;
  setAgentMessageMeta: (
    updater: (prev: Record<string, AgentMessageMeta>) => Record<string, AgentMessageMeta>
  ) => void;
  setSwitchPickerMsgId: (id: string | null) => void;
  maybeDeriveTitle: (prompt: string) => void;
  consumeStagedForSend: (text: string) => Promise<{
    sentMeta: { id: string; fileName: string; kind: "pdf" | "docx" | "text" | "image"; summary: string }[];
    attachmentContext: string;
    images: AiChatImage[];
  }>;
  sessionDocs: () => ProcessedAttachment[];
  scrollToBottom: (behavior?: ScrollBehavior, force?: boolean) => void;
  setUserScrolledUp: (val: boolean) => void;
  sketchDir: () => string | undefined;
  activeFileName: () => string | undefined;
  sketchFiles: () => { name: string; content: string }[] | undefined;
  getEnsureSketchDir: () =>
    | (() => Promise<{ sketchDir: string; activeFileName: string } | null>)
    | undefined;
  onCheckpointRestored: (() => void) | undefined;
  onSwitchBoard?:
    | ((fqbnHint: string, opts?: { skipPrewarm?: boolean; openDrawerOnMiss?: boolean }) => BoardInfo | null)
    | undefined;
  getReviewCodeDiffEnabled: () => boolean;
  upsertMessageAction: (msgId: string, action: AgentAction) => void;
  runUploadAction: (msgId: string, targetCode: string, signal?: AbortSignal) => Promise<void>;
}

export function useAgentChat(options: UseAgentChatOptions) {
  const [inputMessage, setInputMessage] = createSignal<string>("");
  const [isThinking, setIsThinking] = createSignal<boolean>(false);
  const [retryNotice, setRetryNotice] = createSignal<string | null>(null);
  const [streamNotice, setStreamNotice] = createSignal<string | null>(null);
  const [copiedCodeId, setCopiedCodeId] = createSignal<string | null>(null);
  const [appliedCodeId, setAppliedCodeId] = createSignal<string | null>(null);
  const [autonomyMode, setAutonomyMode] = createSignal<AutonomyMode>(
    normalizeAutonomyMode(getStringSetting(SETTINGS_KEYS.AGENT_AUTONOMY_MODE))
  );
  const [thinkingMode, setThinkingMode] = createSignal<ThinkingPreference>(
    normalizeThinkingPreference(getStringSetting(SETTINGS_KEYS.AI_THINKING_MODE, "auto"))
  );

  let agentAbortController: AbortController | null = null;
  const pendingStepApprovals = new Map<string, (approved: boolean) => void>();
  let activeRunTrace: ActiveRunTrace | null = null;

  const waitForStepApproval = (step: AgentStepRecord) =>
    new Promise<boolean>((resolve) => {
      pendingStepApprovals.set(step.id, resolve);
    });

  const handleAutonomyModeChange = (mode: AutonomyMode) => {
    setAutonomyMode(mode);
    setStringSetting(SETTINGS_KEYS.AGENT_AUTONOMY_MODE, mode);
  };
  const handleThinkingModeChange = (mode: ThinkingPreference) => {
    setThinkingMode(mode);
    setStringSetting(SETTINGS_KEYS.AI_THINKING_MODE, mode);
  };
  const handleStopAgent = () => {
    if (agentAbortController) {
      agentAbortController.abort();
      agentAbortController = null;
    }
    for (const [, resolve] of pendingStepApprovals) resolve(false);
    pendingStepApprovals.clear();
  };
  const registerExternalAbortController = () => {
    const controller = new AbortController();
    agentAbortController = controller;
    return controller;
  };
  const clearExternalAbortController = (controller: AbortController) => {
    if (agentAbortController === controller) agentAbortController = null;
  };
  const handleApproveStep = (stepId: string) => {
    const resolver = pendingStepApprovals.get(stepId);
    if (resolver) {
      pendingStepApprovals.delete(stepId);
      resolver(true);
    }
  };
  const handleDenyStep = (stepId: string) => {
    const resolver = pendingStepApprovals.get(stepId);
    if (resolver) {
      pendingStepApprovals.delete(stepId);
      resolver(false);
    }
  };

  const handleRollbackCheckpoint = async (msgId: string, checkpointId: string) => {
    const dir = options.sketchDir();
    if (!dir) return;
    try {
      await gitRestoreCheckpoint(dir, checkpointId);
      options.setChatMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, checkpointRestored: true } : m))
      );
      options.onCheckpointRestored?.();
    } catch (err: unknown) {
      options.setChatMessages((prev) => [
        ...prev,
        {
          id: String(Date.now()),
          role: "flash",
          text: `Failed to restore checkpoint: ${getErrorMessage(err)}`,
        },
      ]);
    }
  };

  onMount(() => {
    if (!isTauri()) return;
    let unlistenRetry: (() => void) | undefined;
    let unlistenStream: (() => void) | undefined;
    let disposed = false;
    let thinkParser = createStreamingThinkParser();
    let needsReasoningTurnSeparator = false;

    void listenEvent<AiRetryStatusPayload>("ai-retry-status", (payload) => {
      const label = payload.providerId
        ? options.config()?.providers[payload.providerId]?.name || payload.providerId
        : undefined;
      setRetryNotice(formatRetryStatusNotice(payload, label));
      if (activeRunTrace && activeRunTrace.sketchDir) {
        void appendAgentTraceEvent(activeRunTrace.sketchDir, {
          runId: activeRunTrace.runId,
          timestampMs: Date.now(),
          step: activeRunTrace.step,
          eventType: "retry",
          ...(payload.providerId || activeRunTrace.provider
            ? { provider: payload.providerId || activeRunTrace.provider }
            : {}),
          ...(payload.model || activeRunTrace.model
            ? { model: payload.model || activeRunTrace.model }
            : {}),
          argsSummary: `attempt=${payload.attempt}/${payload.maxRetries}`,
          resultSummary: `backoff ${payload.delayMs}ms: ${payload.reason}`,
          durationMs: payload.delayMs,
          error: payload.reason,
        });
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenRetry = fn;
    });

    void listenEvent<AiStreamDeltaPayload>("ai-stream-delta", (payload) => {
      if (!isThinking()) return;
      if (payload.turnStart) thinkParser = createStreamingThinkParser();
      const res = reduceAiStreamDelta(options.chatMessages(), payload, {
        thinkParser,
        needsReasoningTurnSeparator,
        currentStreamNotice: streamNotice(),
      });
      if (res.clearRetryNotice) setRetryNotice(null);
      if (res.resetParser) thinkParser = createStreamingThinkParser();
      needsReasoningTurnSeparator = res.needsReasoningTurnSeparator;
      if (res.streamNotice !== streamNotice()) setStreamNotice(res.streamNotice);
      if (res.messages !== options.chatMessages()) {
        options.setChatMessages(() => res.messages);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenStream = fn;
    });

    onCleanup(() => {
      disposed = true;
      unlistenRetry?.();
      unlistenStream?.();
    });
  });

  createEffect(() => {
    if (!isThinking()) {
      setRetryNotice(null);
      setStreamNotice(null);
    }
  });

  const autonomousDeps = {
    ...options,
    thinkingMode,
    setStreamNotice,
    onSwitchBoard: options.onSwitchBoard,
    waitForStepApproval,
    setActiveRunTrace: (t: ActiveRunTrace | null) => (activeRunTrace = t),
    getActiveRunTrace: () => activeRunTrace,
    clearAbortController: () => (agentAbortController = null),
  };
  const directDeps = {
    ...options,
    thinkingMode,
    autonomyMode,
    setStreamNotice,
    onSwitchBoard: options.onSwitchBoard,
  };

  const handleContinueAgent = async (
    sourceMsgId: string,
    override?: { providerId?: string; model?: string }
  ) => {
    const meta = options.agentMessageMeta()[sourceMsgId];
    if (isThinking() || !meta?.historyMessages?.length || !options.sketchDir()?.trim()) return;
    const preferredProviderId = override?.providerId ?? meta.providerId;
    const preferredModel = override ? override.model : meta.model;
    options.setSwitchPickerMsgId(null);
    setIsThinking(true);
    options.setUserScrolledUp(false);
    options.scrollToBottom("smooth", true);
    const controller = new AbortController();
    agentAbortController = controller;
    const flashMsgId = String(Date.now() + 1);
    const preferredProv = preferredProviderId
      ? options.config()?.providers[preferredProviderId]
      : undefined;
    options.setChatMessages((prev) => [
      ...prev,
      {
        id: flashMsgId,
        role: "flash",
        text: "",
        steps: [],
        isStreaming: true,
        ...(preferredProv?.name ? { providerName: preferredProv.name } : {}),
        ...(preferredModel || preferredProv?.selectedModel
          ? { model: preferredModel || preferredProv?.selectedModel }
          : {}),
        timestamp: Date.now(),
      },
    ]);
    setTimeout(() => options.scrollToBottom("smooth", true), 40);
    try {
      await executeAutonomousTurnImpl(autonomousDeps, {
        flashMsgId,
        userGoal: "Continue from where you left off and finish the fix.",
        mode: autonomyMode(),
        controller,
        historyMessages: meta.historyMessages,
        ...(meta.resumeSummary ? { resumeSummary: meta.resumeSummary } : {}),
        ...(preferredProviderId ? { preferredProviderId } : {}),
        ...(preferredModel ? { preferredModel } : {}),
      });
    } catch (err: unknown) {
      options.setChatMessages((prev) =>
        finalizeStreamingErrorMessages(prev, {
          id: String(Date.now() + 1),
          role: "flash",
          text: `Flash encountered an error: ${getErrorMessage(err)}`,
        })
      );
      setTimeout(() => options.scrollToBottom("smooth", true), 40);
    } finally {
      if (agentAbortController === controller) agentAbortController = null;
      options.setChatMessages(stopStreamingFlags);
      setIsThinking(false);
    }
  };

  const handleSwitchProviderAndContinue = async (
    sourceMsgId: string,
    providerId: string,
    modelId?: string
  ) => {
    try {
      if (modelId) {
        await saveAIProvider({ providerId, selectedModel: modelId, makeActive: true });
      } else {
        await setActiveAIProvider(providerId);
      }
      await options.refreshConfig();
      await handleContinueAgent(sourceMsgId, {
        providerId,
        ...(modelId ? { model: modelId } : {}),
      });
    } catch (err: unknown) {
      console.error("Failed to switch provider/model", err);
    }
  };

  const orchestratorDeps = {
    ...options,
    autonomyMode,
    isThinking,
    setIsThinking,
    inputMessage,
    setInputMessage,
    setAbortController: (c: AbortController | null) => (agentAbortController = c),
    getAbortController: () => agentAbortController,
    autonomousDeps,
    directDeps,
  };

  const handleSendMessage = (customPrompt?: string, opts?: SendMessageOptions) =>
    runSendMessageOrchestrator(orchestratorDeps, customPrompt, opts);

  const handleAutoFixError = (errorText: string) =>
    runAutoFixErrorOrchestrator(orchestratorDeps, errorText);

  return {
    inputMessage,
    setInputMessage,
    isThinking,
    setIsThinking,
    retryNotice,
    streamNotice,
    copiedCodeId,
    setCopiedCodeId,
    appliedCodeId,
    setAppliedCodeId,
    autonomyMode,
    thinkingMode,
    handleAutonomyModeChange,
    handleThinkingModeChange,
    handleStopAgent,
    registerExternalAbortController,
    clearExternalAbortController,
    handleApproveStep,
    handleDenyStep,
    handleRollbackCheckpoint,
    handleContinueAgent,
    handleSwitchProviderAndContinue,
    handleSendMessage,
    handleAutoFixError,
  };
}
