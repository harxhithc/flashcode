import { Component, For, Show, createSignal } from "solid-js";
import { AlertTriangle, Brain, ChevronDown, ChevronUp, FileText, Image, RefreshCw } from "lucide-solid";
import {
  formatElapsedMs,
  formatFooterStatsLabel,
  formatShortProviderModel,
  isLongUserMessageText,
  isPendingEmptyStreamMessage,
  resolveActionFallbackText,
} from "../../services/ui/chatMessageModel";
import { AgentAction, ChatMessage } from "./types";
import { formatProviderErrorMessage, stripFlashActionXml } from "./agentResponseParser";
import { AgentStepTimeline } from "./AgentStepTimeline";
import { MessageBody } from "./chatMessage/MessageBody";
import { MessageActions } from "./chatMessage/MessageActions";

export interface AIChatMessageItemProps {
  msg: ChatMessage;
  onOpenProviders: () => void;
  onApplyCode: (code: string, reason?: string) => void;
  onCompile: (overrideCode?: string) => Promise<unknown>;
  onRevertCode: (action: AgentAction) => void;
  onReviewAction?: (msgId: string, action: AgentAction) => void;
  onAutoFixError: (errorText: string) => void;
  onApproveStep?: (stepId: string) => void;
  onDenyStep?: (stepId: string) => void;
  onRollbackCheckpoint?: (msgId: string, checkpointId: string) => void;
  statusNotice?: string | undefined;
  copiedCodeId: string | null;
  onSetCopiedCodeId: (id: string | null) => void;
  appliedCodeId: string | null;
  onSetAppliedCodeId: (id: string | null) => void;
}

export const AIChatMessageItem: Component<AIChatMessageItemProps> = (props) => {
  const isFlash = () => props.msg.role === "flash";
  const [userExpanded, setUserExpanded] = createSignal(false);
  const isLongUserMessage = () => isLongUserMessageText(props.msg.role, props.msg.text || "");
  const hasReasoning = () => Boolean(props.msg.reasoningText?.trim());
  const isActivelyReasoning = () =>
    Boolean(props.msg.isStreaming && hasReasoning() && !props.msg.text.trim());

  const footerStatsLabel = () =>
    formatFooterStatsLabel({
      isFlash: isFlash(),
      isStreaming: props.msg.isStreaming,
      stepsCount: props.msg.steps?.length ?? 0,
      tokenUsage: props.msg.tokenUsage,
      streamStats: props.msg.streamStats,
    });

  const renderAutoSwitchNotice = () => (
    <Show when={props.msg.autoSwitchedFrom}>
      <div class="flex items-center gap-1.5 text-[10px] font-sans text-text-muted mb-1.5">
        <RefreshCw size={10} class="shrink-0" aria-hidden="true" />
        <span>
          Switched from {props.msg.autoSwitchedFrom} to {props.msg.providerName || "fallback"}
        </span>
      </div>
    </Show>
  );

  const renderContent = () => {
    const errNotice = formatProviderErrorMessage(props.msg.text, Boolean(props.msg.isQuotaExceeded));
    if (errNotice.isError) {
      const borderColor = errNotice.isQuota ? "border-warning/70" : "border-danger/70";
      const titleColor = errNotice.isQuota ? "text-warning-text" : "text-danger-text";
      return (
        <div>
          {renderAutoSwitchNotice()}
          <div class={`border-l-2 ${borderColor} pl-2.5 py-0.5 space-y-1 font-sans text-[11px]`}>
            <div class={`flex items-center justify-between ${titleColor} font-medium`}>
              <div class="flex items-center gap-1.5">
                <AlertTriangle size={12} class="shrink-0" />
                <span>{errNotice.title}</span>
              </div>
              <button
                type="button"
                onClick={props.onOpenProviders}
                class="text-[10px] text-accent-text hover:underline cursor-pointer"
              >
                Settings
              </button>
            </div>
            <p class="text-text-muted text-[11px] leading-relaxed break-words">{errNotice.detail}</p>
          </div>
        </div>
      );
    }

    const hasEditAction = Boolean(props.msg.actions?.some((a) => a.type === "edit_code"));
    const rawWithoutUnclosedAction = props.msg.isStreaming
      ? props.msg.text.replace(/<flash_action\b[\s\S]*$/i, "")
      : props.msg.text;
    const baseClean = stripFlashActionXml(rawWithoutUnclosedAction);
    const cleanVisibleText = hasEditAction
      ? baseClean.replace(/```[\s\S]*?```/gi, "").trim()
      : baseClean;
    const displayText =
      cleanVisibleText ||
      resolveActionFallbackText({
        isStreaming: props.msg.isStreaming,
        actions: props.msg.actions,
        stepsCount: props.msg.steps?.length ?? 0,
      });

    return (
      <div class="space-y-2 leading-relaxed min-w-0 max-w-full">
        {renderAutoSwitchNotice()}
        <Show when={props.msg.attachments && props.msg.attachments.length > 0}>
          <div class="flex flex-wrap gap-1 mb-1">
            <For each={props.msg.attachments}>
              {(att) => (
                <span
                  class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-surface border border-border-subtle text-[10px] font-sans text-text-muted"
                  title={att.summary}
                >
                  {att.kind === "image" ? (
                    <Image size={10} class="text-[#A78BFA] shrink-0" />
                  ) : (
                    <FileText size={10} class="text-accent-text shrink-0" />
                  )}
                  <span class="max-w-[140px] truncate">{att.fileName}</span>
                </span>
              )}
            </For>
          </div>
        </Show>
        <MessageBody
          msgId={props.msg.id}
          isFlash={isFlash()}
          displayText={displayText}
          hasEditAction={hasEditAction}
          copiedCodeId={props.copiedCodeId}
          appliedCodeId={props.appliedCodeId}
          onApplyCode={props.onApplyCode}
          onSetCopiedCodeId={props.onSetCopiedCodeId}
          onSetAppliedCodeId={props.onSetAppliedCodeId}
        />
        <MessageActions
          msgId={props.msg.id}
          isFlash={isFlash()}
          actions={props.msg.actions}
          hasReviewHandler={Boolean(props.onReviewAction)}
          onReviewAction={props.onReviewAction}
          onRevertCode={props.onRevertCode}
          onAutoFixError={props.onAutoFixError}
        />
      </div>
    );
  };

  return (
    <Show when={!isPendingEmptyStreamMessage(props.msg, props.statusNotice)}>
      <div class={`flex flex-col ${isFlash() ? "items-start" : "items-end"}`}>
        <div class="flex items-center gap-1.5 mb-1 px-0.5 font-sans text-[10px] text-text-muted">
          <Show when={isFlash()} fallback={<span>You</span>}>
            <span class="text-accent-text font-semibold">Flash</span>
            <Show when={props.msg.providerName || props.msg.model}>
              <span
                class="text-text-muted font-mono text-[9.5px] truncate max-w-[220px]"
                title={props.msg.model || props.msg.providerName}
              >
                {formatShortProviderModel(props.msg.providerName, props.msg.model)}
              </span>
            </Show>
          </Show>
        </div>
        <div
          class={
            isFlash()
              ? "w-full min-w-0 max-w-full py-0.5 px-0.5 text-text-primary font-sans"
              : "px-3 py-2 rounded-xl rounded-br-sm bg-bg-elevated border border-border-subtle text-text-primary max-w-[90%] min-w-0 font-sans text-[12px]"
          }
        >
          <Show
            when={
              isFlash() &&
              ((props.msg.steps?.length ?? 0) > 0 ||
                (Boolean(props.msg.isStreaming) && Boolean(props.statusNotice)))
            }
          >
            <AgentStepTimeline
              steps={props.msg.steps || []}
              isStreaming={props.msg.isStreaming}
              statusNotice={props.msg.isStreaming ? props.statusNotice : undefined}
              tokenUsage={props.msg.tokenUsage}
              onApproveStep={props.onApproveStep}
              onDenyStep={props.onDenyStep}
            />
          </Show>
          <Show when={isFlash() && hasReasoning()}>
            <div class="my-1 inline-flex items-center gap-1.5 text-[10px] text-text-muted select-none">
              <Brain
                size={10}
                class={
                  isActivelyReasoning()
                    ? "text-accent-text animate-pulse shrink-0"
                    : "text-text-muted/80 shrink-0"
                }
              />
              <span>{isActivelyReasoning() ? "Thinking…" : "Thought"}</span>
              <Show
                when={
                  typeof props.msg.streamStats?.elapsedMs === "number" &&
                  props.msg.streamStats.elapsedMs > 0
                    ? formatElapsedMs(props.msg.streamStats.elapsedMs)
                    : null
                }
              >
                {(elapsed) => (
                  <span class="font-mono text-[9.5px] text-text-muted/75 tabular-nums">
                    · {elapsed()}
                  </span>
                )}
              </Show>
            </div>
          </Show>
          <Show
            when={!isFlash() && isLongUserMessage() && !userExpanded()}
            fallback={renderContent()}
          >
            <div class="space-y-1">
              <div class="line-clamp-3 text-[12px] leading-relaxed text-text-secondary break-words whitespace-pre-wrap">
                {props.msg.text}
              </div>
            </div>
          </Show>
          <Show when={!isFlash() && isLongUserMessage()}>
            <div class="mt-1 flex justify-end">
              <button
                type="button"
                onClick={() => setUserExpanded((prev) => !prev)}
                class="inline-flex items-center gap-0.5 text-[10px] text-text-muted hover:text-text-primary transition-colors cursor-pointer"
                aria-expanded={userExpanded()}
                title={userExpanded() ? "Collapse message" : "Expand full message"}
              >
                <Show when={userExpanded()} fallback={<ChevronDown size={12} />}>
                  <ChevronUp size={12} />
                </Show>
              </button>
            </div>
          </Show>
          <Show when={footerStatsLabel()}>
            {(stats) => (
              <div class="mt-1.5 flex items-center gap-1.5 text-[9.5px] text-text-muted/80 font-mono tabular-nums">
                <span>{stats()}</span>
              </div>
            )}
          </Show>
          <MessageActions
            msgId={props.msg.id}
            isFlash={isFlash()}
            checkpointId={props.msg.checkpointId}
            checkpointRestored={props.msg.checkpointRestored}
            onRevertCode={props.onRevertCode}
            onAutoFixError={props.onAutoFixError}
            onRollbackCheckpoint={props.onRollbackCheckpoint}
          />
        </div>
      </div>
    </Show>
  );
};
