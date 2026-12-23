import { Component, For, Show } from "solid-js";
import { ChevronDown, Loader2, Play, RefreshCw, Zap } from "lucide-solid";
import type { AIConfigResponse } from "../../../services/ai";
import type { AgentAction, AgentMessageMeta, ChatMessage } from "../types";
import { AIChatMessageItem } from "../AIChatMessageItem";

export interface SwitchTargetItem {
  id: string;
  name: string;
  defaultModel?: string | undefined;
  selectedModel?: string | undefined;
  models: Array<{ id: string; name: string }>;
}

export interface CopilotChatViewProps {
  messages: ChatMessage[];
  agentMessageMeta: Record<string, AgentMessageMeta>;
  config: AIConfigResponse | null;
  isThinking: boolean;
  retryNotice: string | null;
  streamNotice: string | null;
  userScrolledUp: boolean;
  switchPickerMsgId: string | null;
  copiedCodeId: string | null;
  appliedCodeId: string | null;
  onSetChatContainerRef: (el: HTMLDivElement) => void;
  onSetMessagesEndRef: (el: HTMLDivElement) => void;
  onChatScroll: () => void;
  onScrollToBottomClick: () => void;
  onOpenProviders: () => void;
  onApplyCode: (code: string, reason?: string) => void;
  onCompile: (overrideCode?: string) => Promise<unknown>;
  onRevertCode: (action: AgentAction) => void;
  onReviewAction: (msgId: string, action: AgentAction) => void;
  onAutoFixError: (errorText: string) => void;
  onApproveStep: (stepId: string) => void;
  onDenyStep: (stepId: string) => void;
  onRollbackCheckpoint: (msgId: string, checkpointId: string) => void;
  onSetCopiedCodeId: (id: string | null) => void;
  onSetAppliedCodeId: (id: string | null) => void;
  onSetSwitchPickerMsgId: (id: string | null) => void;
  onContinueAgent: (msgId: string) => void;
  onSwitchProviderAndContinue: (msgId: string, providerId: string, modelId?: string) => void;
  switchTargetsFor: (msgId: string) => SwitchTargetItem[];
}

export const CopilotChatView: Component<CopilotChatViewProps> = (props) => {
  return (
    <div class="flex-1 relative overflow-hidden flex flex-col">
      <div
        ref={(el) => props.onSetChatContainerRef(el)}
        onScroll={() => props.onChatScroll()}
        class="flex-1 p-3 pb-8 overflow-y-auto overflow-x-hidden overscroll-contain space-y-3.5 scroll-smooth no-scrollbar flex flex-col"
      >
        <Show
          when={props.messages.some((m) => m.id !== "intro")}
          fallback={
            <div class="flex-1 flex flex-col items-center justify-center text-center px-6 py-10 select-none">
              <Zap size={28} strokeWidth={1.5} class="text-text-muted/30 mb-3.5" aria-hidden="true" />
              <p class="text-[15px] font-medium tracking-tight text-text-secondary leading-snug max-w-[220px]">
                Ready when you are.
                <br />
                What&apos;s next?
              </p>
            </div>
          }
        >
          {/* Chat Messages */}
          <For each={props.messages.filter((m) => m.id !== "intro")}>
            {(msg) => {
              const meta = () => props.agentMessageMeta[msg.id];
              const canRecover = () => {
                const m = meta();
                return (
                  msg.role === "flash" &&
                  !msg.isStreaming &&
                  (m?.runStatus === "max_steps_reached" ||
                    m?.runStatus === "no_progress" ||
                    m?.runStatus === "error" ||
                    m?.runStatus === "blocked_by_policy") &&
                  Boolean(m?.historyMessages?.length)
                );
              };
              const switchTargets = () => props.switchTargetsFor(msg.id);
              return (
                <div class="space-y-1.5">
                  <AIChatMessageItem
                    msg={msg}
                    onOpenProviders={props.onOpenProviders}
                    onApplyCode={props.onApplyCode}
                    onCompile={props.onCompile}
                    onRevertCode={props.onRevertCode}
                    onReviewAction={props.onReviewAction}
                    onAutoFixError={props.onAutoFixError}
                    onApproveStep={props.onApproveStep}
                    onDenyStep={props.onDenyStep}
                    onRollbackCheckpoint={props.onRollbackCheckpoint}
                    statusNotice={
                      msg.isStreaming
                        ? props.retryNotice || props.streamNotice || undefined
                        : undefined
                    }
                    copiedCodeId={props.copiedCodeId}
                    onSetCopiedCodeId={props.onSetCopiedCodeId}
                    appliedCodeId={props.appliedCodeId}
                    onSetAppliedCodeId={props.onSetAppliedCodeId}
                  />

                  <Show when={canRecover()}>
                    <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={props.isThinking}
                        onClick={() => props.onContinueAgent(msg.id)}
                        class="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-primary text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        <Play size={10} />
                        <span>Continue</span>
                      </button>

                      <button
                        type="button"
                        disabled={props.isThinking}
                        onClick={() =>
                          props.onSetSwitchPickerMsgId(
                            props.switchPickerMsgId === msg.id ? null : msg.id
                          )
                        }
                        class="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-secondary hover:text-text-primary text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        <RefreshCw size={10} />
                        <span>Switch model</span>
                      </button>
                    </div>

                    <Show when={props.switchPickerMsgId === msg.id && canRecover()}>
                      <div class="p-2.5 rounded-lg bg-bg-elevated border border-border-subtle space-y-2">
                        <div class="text-[10px] font-medium text-text-muted">
                          Resume with another model
                        </div>
                        <Show
                          when={switchTargets().length > 0}
                          fallback={
                            <div class="text-[10px] text-text-muted">
                              No tool-capable model can accept this run's history. Configure
                              one in Settings or continue with the current provider.
                            </div>
                          }
                        >
                          <For each={switchTargets()}>
                            {(target) => (
                              <div class="space-y-1">
                                <button
                                  type="button"
                                  disabled={props.isThinking}
                                  onClick={() =>
                                    props.onSwitchProviderAndContinue(
                                      msg.id,
                                      target.id,
                                      target.defaultModel
                                    )
                                  }
                                  class={`px-2 py-1 rounded text-[10px] border cursor-pointer transition-colors ${
                                    props.config?.activeProviderId === target.id
                                      ? "bg-bg-hover border-border-strong text-text-primary"
                                      : "bg-bg-surface border-border-subtle text-text-secondary hover:bg-bg-hover"
                                  }`}
                                >
                                  {target.name}
                                </button>
                                <Show
                                  when={
                                    props.config?.presetProviders.find(
                                      (p) => p.id === target.id
                                    )?.supportsModelSelection !== false
                                  }
                                >
                                  <div class="flex flex-wrap gap-1 pl-1">
                                    <For each={target.models}>
                                      {(model) => (
                                        <button
                                          type="button"
                                          disabled={props.isThinking}
                                          onClick={() =>
                                            props.onSwitchProviderAndContinue(
                                              msg.id,
                                              target.id,
                                              model.id
                                            )
                                          }
                                          class={`px-1.5 py-0.5 rounded border text-[9px] cursor-pointer transition-colors ${
                                            model.id === target.selectedModel
                                              ? "bg-bg-hover border-border-strong text-text-primary"
                                              : "bg-bg-canvas border-border-subtle text-text-muted hover:text-text-primary hover:bg-bg-hover"
                                          }`}
                                        >
                                          {model.name}
                                        </button>
                                      )}
                                    </For>
                                  </div>
                                </Show>
                              </div>
                            )}
                          </For>
                        </Show>
                      </div>
                    </Show>
                  </Show>
                </div>
              );
            }}
          </For>
        </Show>

        {/* Thinking Indicator (agent runs show their single-line status inline instead) */}
        <Show
          when={
            props.isThinking &&
            !props.messages.some(
              (m) =>
                (m.isStreaming &&
                  ((m.steps?.length ?? 0) > 0 || Boolean(props.retryNotice || props.streamNotice))) ||
                Boolean(m.actions?.some((a) => a.status === "running"))
            )
          }
        >
          <div class="flex items-center gap-1.5 px-1 py-1 font-sans text-[10px] text-text-muted w-fit">
            <Loader2 size={11} class="animate-spin text-accent-text shrink-0" />
            <span>{props.retryNotice || props.streamNotice || "Thinking..."}</span>
          </div>
        </Show>

        <div ref={(el) => props.onSetMessagesEndRef(el)} class="h-px w-full" />
      </div>

      {/* Scroll-to-bottom floating button (horizontally centered above input box) */}
      <Show when={props.userScrolledUp}>
        <div class="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center z-20">
          <button
            type="button"
            onClick={() => props.onScrollToBottomClick()}
            class="pointer-events-auto p-1.5 rounded-full bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-secondary hover:text-text-primary shadow-md transition-colors duration-150 ease-out cursor-pointer select-none"
            title="Scroll to bottom"
            aria-label="Scroll to bottom"
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </Show>
    </div>
  );
};
