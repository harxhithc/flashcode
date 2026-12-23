import { Component, Show, createEffect, createSignal, onMount } from "solid-js";
import type { BoardInfo } from "../services/hardware";
import { modelSupportsVision as supportsVisionModel } from "../services/providerAdapters/detection";
import { compactMessagesForModel } from "../services/agent/transcript";
import {
  COMMUNITY_EDITION,
  getBuildEdition,
  isFeatureEnabled,
  type BuildEditionInfo,
} from "../services/edition";
import { AIProvidersView } from "./ai/AIProvidersView";
import { AIHistoryView } from "./ai/AIHistoryView";
import { useAgentAttachments } from "./ai/useAgentAttachments";
import type { AgentMessageMeta, ChatMessage } from "./ai/types";
import { useCopilotSessions } from "./ai/copilot/useCopilotSessions";
import { useProviderConfig } from "./ai/copilot/useProviderConfig";
import { useModelSelection } from "./ai/copilot/useModelSelection";
import { useAgentActions } from "./ai/copilot/useAgentActions";
import { useAgentChat } from "./ai/copilot/useAgentChat";
import { useCopilotLayout } from "./ai/copilot/useCopilotLayout";
import { CopilotHeader } from "./ai/copilot/CopilotHeader";
import { CopilotChatView } from "./ai/copilot/CopilotChatView";
import { AIChatInput } from "./ai/AIChatInput";

export interface AICopilotDrawerProps {
  isOpen: boolean;
  width?: number | (() => number);
  viewMode?: "chat" | "providers" | "history";
  onViewModeChange?: (mode: "chat" | "providers" | "history") => void;
  onWidthChange?: (width: number) => void;
  onResetWidth?: () => void;
  onClose: () => void;
  onInsertCode?: (code: string) => void;
  onApplyCode: (newCode: string, reason?: string) => void;
  onApplyFileEdit?: (filePath: string, newCode: string, reason?: string) => Promise<void> | void;
  onEnsureSketchDir?: () => Promise<{ sketchDir: string; activeFileName: string } | null>;
  sketchFiles?: { name: string; content: string }[];
  pendingExternalPrompt?: {
    nonce: number;
    prompt: string;
    rawErrorLogs?: string | undefined;
    backgroundContext?: string | undefined;
  } | null;
  onConsumeExternalPrompt?: (nonce: number) => void;
  onCompile: (
    overrideCode?: string,
    opts?: { suppressErrorCard?: boolean; boardOverride?: BoardInfo; signal?: AbortSignal | undefined }
  ) => Promise<{
    success: boolean;
    elapsed_ms: number;
    stdout: string;
    stderr: string;
    error?: string;
  }>;
  onSwitchBoard?:
    | ((fqbnHint: string, opts?: { skipPrewarm?: boolean; openDrawerOnMiss?: boolean }) => BoardInfo | null)
    | undefined;
  onUpload: (
    overrideCode?: string,
    forcedSpeed?: number | string,
    signal?: AbortSignal | undefined
  ) => Promise<{
    success: boolean;
    elapsed_ms: number;
    stdout: string;
    stderr: string;
    error?: string;
  }>;
  currentCode?: string;
  activeFileName?: string;
  sketchDir?: string;
  selectedBoard?: { name?: string; fqbn?: string } | null;
  selectedPort?: { port_name?: string } | null;
  isCompiling?: boolean;
  isUploading?: boolean;
  onCheckpointRestored?: () => void;
  onReviewCodeDiff?: (req: {
    fileName: string;
    originalCode: string;
    proposedCode: string;
    reason: string;
    onConfirm: (mergedCode: string) => void;
  }) => void;
}

export const AICopilotDrawer: Component<AICopilotDrawerProps> = (props) => {
  const [internalViewMode, setInternalViewMode] = createSignal<"chat" | "providers" | "history">(
    props.viewMode || "chat"
  );
  createEffect(() => {
    if (props.viewMode) setInternalViewMode(props.viewMode);
  });
  const viewMode = () => internalViewMode();
  const setViewMode = (mode: "chat" | "providers" | "history") => {
    setInternalViewMode(mode);
    if (props.isOpen) props.onViewModeChange?.(mode);
  };

  const [editionInfo, setEditionInfo] = createSignal<BuildEditionInfo>(COMMUNITY_EDITION);
  const canUseAutoHeal = () => isFeatureEnabled(editionInfo(), "agent_tools");
  const canAttachDatasheets = () => isFeatureEnabled(editionInfo(), "datasheet_rag");

  const provider = useProviderConfig({ onSavedNavigateToChat: () => setViewMode("chat") });

  let clearAttachmentsFn: () => void = () => {};
  let resetScrollAndFocusFn: () => void = () => {};
  let smallModelModeFn: () => boolean = () => false;

  const compactMetaForSessionPersistence = (
    metaMap: Record<string, AgentMessageMeta>,
    msgs: ChatMessage[]
  ): Record<string, AgentMessageMeta> => {
    const validIds = new Set(msgs.map((m) => m.id));
    const maxHistoryChars = smallModelModeFn() ? 24_000 : 80_000;
    const compacted: Record<string, AgentMessageMeta> = {};
    for (const [id, entry] of Object.entries(metaMap)) {
      if (!validIds.has(id)) continue;
      compacted[id] = {
        ...entry,
        ...(entry.historyMessages?.length
          ? { historyMessages: compactMessagesForModel(entry.historyMessages, maxHistoryChars) }
          : {}),
      };
    }
    return compacted;
  };

  const sessions = useCopilotSessions({
    compactMeta: compactMetaForSessionPersistence,
    onClearAttachments: () => clearAttachmentsFn(),
    onSwitchToChat: () => setViewMode("chat"),
    onResetScrollAndFocus: () => resetScrollAndFocusFn(),
  });

  const model = useModelSelection({
    config: provider.config,
    activeProvider: provider.activeProvider,
    selectedPresetId: provider.selectedPresetId,
    apiKeyInput: provider.apiKeyInput,
    baseUrlInput: provider.baseUrlInput,
    selectedModelInput: provider.selectedModelInput,
    setSelectedModelInput: provider.setSelectedModelInput,
    resolvedLocalModel: provider.resolvedLocalModel,
    resolvedLocalCapabilities: provider.resolvedLocalCapabilities,
    agentMessageMeta: sessions.agentMessageMeta,
    refreshConfig: provider.refreshConfig,
    onSwitchToChat: () => setViewMode("chat"),
  });
  smallModelModeFn = model.isSmallModelMode;

  const agentAttachments = useAgentAttachments(
    () => props.isOpen && viewMode() === "chat",
    () => props.sketchDir
  );
  clearAttachmentsFn = () => agentAttachments.clearAll();

  let setThinkingFn: (val: boolean) => void = () => {};
  let registerAbortFn: () => AbortController = () => new AbortController();
  let clearAbortFn: (controller: AbortController) => void = () => {};
  let scrollToBottomFn: (behavior?: ScrollBehavior, force?: boolean) => void = () => {};
  let setUserScrolledUpFn: (val: boolean) => void = () => {};

  const actions = useAgentActions({
    chatMessages: sessions.chatMessages,
    setChatMessages: sessions.setChatMessages,
    setIsThinking: (val) => setThinkingFn(val),
    activeFileName: () => props.activeFileName,
    currentCode: () => props.currentCode,
    sketchFiles: () => props.sketchFiles,
    selectedBoard: () => props.selectedBoard,
    selectedPort: () => props.selectedPort,
    onApplyCode: (code, reason) => props.onApplyCode(code, reason),
    getApplyFileEdit: () => props.onApplyFileEdit,
    onCompile: (overrideCode, opts) => props.onCompile(overrideCode, opts),
    onSwitchBoard: props.onSwitchBoard,
    onUpload: (overrideCode, forcedSpeed, signal) => props.onUpload(overrideCode, forcedSpeed, signal),
    registerAbortController: () => registerAbortFn(),
    clearAbortController: (c) => clearAbortFn(c),
    getReviewCodeDiff: () => props.onReviewCodeDiff,
  });

  const chat = useAgentChat({
    config: provider.config,
    activeProvider: provider.activeProvider,
    resolvedLocalModel: provider.resolvedLocalModel,
    resolvedLocalCapabilities: provider.resolvedLocalCapabilities,
    refreshResolvedLocalModel: provider.refreshResolvedLocalModel,
    refreshConfig: provider.refreshConfig,
    activeSupportsThinkingToggle: model.activeSupportsThinkingToggle,
    isSmallModelMode: model.isSmallModelMode,
    canUseAutoHeal,
    chatMessages: sessions.chatMessages,
    setChatMessages: sessions.setChatMessages,
    agentMessageMeta: sessions.agentMessageMeta,
    setAgentMessageMeta: sessions.setAgentMessageMeta,
    setSwitchPickerMsgId: sessions.setSwitchPickerMsgId,
    maybeDeriveTitle: sessions.maybeDeriveTitle,
    consumeStagedForSend: agentAttachments.consumeStagedForSend,
    sessionDocs: agentAttachments.sessionDocs,
    scrollToBottom: (behavior, force) => scrollToBottomFn(behavior, force),
    setUserScrolledUp: (val) => setUserScrolledUpFn(val),
    sketchDir: () => props.sketchDir,
    activeFileName: () => props.activeFileName,
    currentCode: () => props.currentCode,
    sketchFiles: () => props.sketchFiles,
    selectedBoard: () => props.selectedBoard,
    selectedPort: () => props.selectedPort,
    onApplyCode: (code, reason) => props.onApplyCode(code, reason),
    getApplyFileEdit: () => props.onApplyFileEdit,
    getEnsureSketchDir: () => props.onEnsureSketchDir,
    onCheckpointRestored: props.onCheckpointRestored,
    onSwitchBoard: props.onSwitchBoard,
    getReviewCodeDiffEnabled: () => Boolean(props.onReviewCodeDiff),
    upsertMessageAction: actions.upsertMessageAction,
    runUploadAction: actions.runUploadAction,
    runVerifyAndHealLoop: actions.runVerifyAndHealLoop,
    openCodeDiffReview: actions.openCodeDiffReview,
  });
  setThinkingFn = chat.setIsThinking;
  registerAbortFn = chat.registerExternalAbortController;
  clearAbortFn = chat.clearExternalAbortController;

  const layout = useCopilotLayout({
    width: () => props.width,
    onWidthChange: (w) => props.onWidthChange?.(w),
    onResetWidth: () => props.onResetWidth?.(),
    messageCount: () => sessions.chatMessages().length,
    isThinking: chat.isThinking,
  });
  scrollToBottomFn = layout.scrollToBottom;
  setUserScrolledUpFn = layout.setUserScrolledUp;
  resetScrollAndFocusFn = () => {
    layout.setUserScrolledUp(false);
    layout.focusChatInput(50, true);
  };

  onMount(() => {
    void provider.refreshConfig();
    void getBuildEdition().then((info) => setEditionInfo(info));
  });

  const visionWarning = () => {
    const hasImages = agentAttachments.attachments().some((a) => a.kind === "image");
    if (!hasImages) return null;
    const provId = provider.config()?.activeProviderId || "";
    const preset = provider.config()?.presetProviders.find((p) => p.id === provId);
    const resolved = provId === "lmstudio" ? provider.resolvedLocalModel() : null;
    if (preset?.supportsModelSelection === false && !resolved) return null;
    if (provId === "lmstudio" && provider.resolvedLocalCapabilities()?.supportsVision === true) {
      return null;
    }
    const modelName = resolved || provider.activeProvider()?.selectedModel || "";
    if (!modelName || supportsVisionModel(provId, modelName)) return null;
    return `Selected model (${modelName}) may not support images. Switch to a vision model (e.g. gpt-4o, claude-3.5, llava).`;
  };

  let lastConsumedPromptNonce = 0;
  createEffect(() => {
    const ext = props.pendingExternalPrompt;
    if (!ext || !props.isOpen || ext.nonce === lastConsumedPromptNonce) return;
    lastConsumedPromptNonce = ext.nonce;
    props.onConsumeExternalPrompt?.(ext.nonce);
    setViewMode("chat");
    if (chat.isThinking()) {
      chat.setInputMessage(ext.prompt);
      layout.focusChatInput(40, false);
    } else {
      const sendOpts =
        ext.rawErrorLogs || ext.backgroundContext
          ? {
              ...(ext.rawErrorLogs ? { rawErrorLogs: ext.rawErrorLogs } : {}),
              ...(ext.backgroundContext ? { backgroundContext: ext.backgroundContext } : {}),
            }
          : undefined;
      void chat.handleSendMessage(ext.prompt, sendOpts);
    }
  });

  return (
    <Show when={props.isOpen}>
      <aside
        ref={(el) => {
          layout.setDrawerRef(el);
          el.style.width = `${layout.getWidth()}px`;
          el.style.maxWidth = "45vw";
          el.style.minWidth = "260px";
        }}
        class="bg-bg-surface border-l border-border-subtle flex flex-col font-sans text-xs z-20 h-full shadow-2xl relative shrink-0 transition-[width] duration-75 ease-out"
        classList={{ "transition-none": layout.isResizing() }}
      >
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize Flash AI panel"
          aria-valuenow={layout.getWidth()}
          aria-valuemin={260}
          aria-valuemax={720}
          onMouseDown={layout.handleStartResize}
          onDblClick={() => props.onResetWidth?.()}
          onKeyDown={layout.handleResizeKeyDown}
          class="absolute -left-1.5 top-0 bottom-0 w-3 cursor-col-resize touch-none z-30 group flex items-center justify-center hover:bg-accent-tint focus-visible:outline-none transition-colors"
          title="Drag to resize Flash AI panel (Double-click or Enter to reset width)"
        >
          <div class={`w-[2px] h-full transition-colors ${layout.isResizing() ? "bg-accent" : "bg-transparent group-hover:bg-accent/70"}`} />
        </div>

        <CopilotHeader
          viewMode={viewMode()}
          activeTitle={sessions.activeSession()?.title || "New Chat"}
          isCurrentSessionEmpty={sessions.isCurrentSessionEmpty()}
          savedSessionCount={sessions.savedSessions().length}
          isSmallModelMode={model.isSmallModelMode()}
          smallModelLabel={
            provider.activeProvider()?.id === "lmstudio" && provider.resolvedLocalModel()
              ? provider.resolvedLocalModel()!
              : provider.activeProvider()?.selectedModel
          }
          onSetViewMode={setViewMode}
          onCreateNewChat={sessions.handleCreateNewChat}
          onClose={props.onClose}
        />

        <Show when={viewMode() === "providers"}>
          <AIProvidersView
            config={provider.config()}
            selectedPresetId={provider.selectedPresetId()}
            onSelectPresetId={provider.setSelectedPresetId}
            autoFailover={provider.autoFailover()}
            onToggleAutoFailover={provider.handleToggleAutoFailover}
            apiKeyInput={provider.apiKeyInput()}
            onApiKeyInput={provider.setApiKeyInput}
            onAddKey={provider.handleAddKey}
            onRemoveKey={provider.handleRemoveKey}
            baseUrlInput={provider.baseUrlInput()}
            onBaseUrlInput={provider.setBaseUrlInput}
            selectedModelInput={provider.selectedModelInput()}
            onSelectedModelInput={provider.setSelectedModelInput}
            providerEnabledInput={provider.providerEnabledInput()}
            onProviderEnabledInput={provider.setProviderEnabledInput}
            temperatureInput={provider.temperatureInput()}
            onTemperatureInput={provider.setTemperatureInput}
            maxTokensInput={provider.maxTokensInput()}
            onMaxTokensInput={provider.setMaxTokensInput}
            openRouterSortInput={provider.openRouterSortInput()}
            onOpenRouterSortInput={provider.setOpenRouterSortInput}
            openRouterAllowFallbacksInput={provider.openRouterAllowFallbacksInput()}
            onOpenRouterAllowFallbacksInput={provider.setOpenRouterAllowFallbacksInput}
            openRouterDataCollectionInput={provider.openRouterDataCollectionInput()}
            onOpenRouterDataCollectionInput={provider.setOpenRouterDataCollectionInput}
            openRouterZdrInput={provider.openRouterZdrInput()}
            onOpenRouterZdrInput={provider.setOpenRouterZdrInput}
            openRouterOrderInput={provider.openRouterOrderInput()}
            onOpenRouterOrderInput={provider.setOpenRouterOrderInput}
            openRouterIgnoreInput={provider.openRouterIgnoreInput()}
            onOpenRouterIgnoreInput={provider.setOpenRouterIgnoreInput}
            openRouterFallbackModelsInput={provider.openRouterFallbackModelsInput()}
            onOpenRouterFallbackModelsInput={provider.setOpenRouterFallbackModelsInput}
            openRouterSiteUrlInput={provider.openRouterSiteUrlInput()}
            onOpenRouterSiteUrlInput={provider.setOpenRouterSiteUrlInput}
            openRouterAppNameInput={provider.openRouterAppNameInput()}
            onOpenRouterAppNameInput={provider.setOpenRouterAppNameInput}
            onResetProviderOptions={provider.resetProviderOptionsForm}
            showKey={provider.showKey()}
            onToggleShowKey={() => provider.setShowKey(!provider.showKey())}
            isTesting={provider.isTesting()}
            testResult={provider.testResult()}
            isPullingModels={model.isPullingModels()}
            pullStatusNotice={model.pullStatusNotice()}
            currentTopModels={model.currentTopModels()}
            currentAllModels={model.currentAllModels()}
            providerToDelete={provider.providerToDelete()}
            onSetProviderToDelete={provider.setProviderToDelete}
            onConfirmDelete={provider.handleConfirmDelete}
            onPullModels={model.handlePullModels}
            onTestConnection={provider.handleTestConnection}
            onSaveProvider={provider.handleSaveProvider}
            onSetActive={model.handleSetActive}
            onBackToChat={() => setViewMode("chat")}
          />
        </Show>

        <Show when={viewMode() === "history"}>
          <AIHistoryView
            sessions={sessions.savedSessions()}
            filteredSessions={sessions.filteredSessions()}
            currentSessionId={sessions.currentSessionId()}
            historySearch={sessions.historySearch()}
            onSearchChange={sessions.setHistorySearch}
            onSelectSession={sessions.handleSwitchSession}
            onDeleteSession={sessions.handleDeleteSession}
            onCreateNewChat={sessions.handleCreateNewChat}
            onClearAllHistory={sessions.handleClearAllHistory}
            onBackToChat={() => setViewMode("chat")}
          />
        </Show>

        <Show when={viewMode() === "chat"}>
          <div class="flex-1 flex flex-col overflow-hidden">
            <CopilotChatView
              messages={sessions.chatMessages()}
              agentMessageMeta={sessions.agentMessageMeta()}
              config={provider.config()}
              isThinking={chat.isThinking()}
              retryNotice={chat.retryNotice()}
              streamNotice={chat.streamNotice()}
              userScrolledUp={layout.userScrolledUp()}
              switchPickerMsgId={sessions.switchPickerMsgId()}
              copiedCodeId={chat.copiedCodeId()}
              appliedCodeId={chat.appliedCodeId()}
              onSetChatContainerRef={layout.setChatContainerRef}
              onSetMessagesEndRef={layout.setMessagesEndRef}
              onChatScroll={layout.handleChatScroll}
              onScrollToBottomClick={() => {
                layout.setUserScrolledUp(false);
                layout.scrollToBottom("smooth", true);
              }}
              onOpenProviders={() => setViewMode("providers")}
              onApplyCode={props.onApplyCode}
              onCompile={props.onCompile}
              onRevertCode={actions.handleRevertCode}
              onReviewAction={(targetMsgId, act) => {
                if (!act.appliedCode) return;
                actions.openCodeDiffReview(
                  targetMsgId,
                  act.id,
                  act.previousCode ?? props.currentCode ?? "",
                  act.appliedCode,
                  `Review proposed changes${act.filePath ? ` to ${act.filePath}` : ""}`,
                  undefined,
                  act.filePath
                );
              }}
              onAutoFixError={(err) => void chat.handleAutoFixError(err)}
              onApproveStep={chat.handleApproveStep}
              onDenyStep={chat.handleDenyStep}
              onRollbackCheckpoint={(id, cp) => void chat.handleRollbackCheckpoint(id, cp)}
              onSetCopiedCodeId={chat.setCopiedCodeId}
              onSetAppliedCodeId={chat.setAppliedCodeId}
              onSetSwitchPickerMsgId={sessions.setSwitchPickerMsgId}
              onContinueAgent={(id) => void chat.handleContinueAgent(id)}
              onSwitchProviderAndContinue={(id, provId, modelId) =>
                void chat.handleSwitchProviderAndContinue(id, provId, modelId)
              }
              switchTargetsFor={model.switchTargetsFor}
            />
            <AIChatInput
              inputMessage={chat.inputMessage()}
              onInputMessageChange={chat.setInputMessage}
              onSendMessage={() => chat.handleSendMessage()}
              isThinking={chat.isThinking()}
              activeProvider={provider.activeProvider()}
              activeModelDisplayName={model.activeModelDisplayName()}
              showModelDropdown={model.showModelDropdown()}
              onToggleModelDropdown={model.setShowModelDropdown}
              currentActiveTopModels={model.currentActiveTopModels()}
              savedProviders={Object.values(provider.config()?.providers || {})}
              activeProviderId={provider.config()?.activeProviderId || null}
              onQuickSwitchModel={model.handleQuickSwitchModel}
              onSetActiveProvider={model.handleSetActive}
              onOpenProviders={() => setViewMode("providers")}
              setInputRef={layout.setChatInputRef}
              attachments={agentAttachments.attachments()}
              sessionDocs={agentAttachments.sessionDocs()}
              onPickAttachments={() => void agentAttachments.handlePickFiles()}
              onRemoveAttachment={agentAttachments.removeAttachment}
              onRemoveSessionDoc={agentAttachments.removeSessionDoc}
              isDraggingOver={agentAttachments.isDraggingOver()}
              attachError={agentAttachments.attachError()}
              visionWarning={visionWarning()}
              autonomyMode={chat.autonomyMode()}
              onChangeAutonomyMode={chat.handleAutonomyModeChange}
              thinkingMode={chat.thinkingMode()}
              onChangeThinkingMode={chat.handleThinkingModeChange}
              supportsThinkingToggle={model.activeSupportsThinkingToggle()}
              onStopAgent={chat.handleStopAgent}
              canAttachDatasheets={canAttachDatasheets()}
            />
          </div>
        </Show>
      </aside>
    </Show>
  );
};
