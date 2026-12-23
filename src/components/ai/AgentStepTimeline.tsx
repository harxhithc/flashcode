// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { Component, For, Show, createSignal } from "solid-js";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-solid";
import type { AgentStepRecord } from "../../services/agent/types";
import type { AiTokenUsage } from "../../services/ai";

export interface AgentStepTimelineProps {
  steps: AgentStepRecord[];
  isStreaming?: boolean | undefined;
  statusNotice?: string | undefined;
  tokenUsage?: AiTokenUsage | undefined;
  onApproveStep?: ((stepId: string) => void) | undefined;
  onDenyStep?: ((stepId: string) => void) | undefined;
}

function formatElapsed(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

/**
 * Single-line activity indicator while streaming or awaiting approval, with a
 * collapsible post-run step summary once finished. Tool internals stay out of
 * the chat so the conversation reads like a compact assistant transcript.
 */
export const AgentStepTimeline: Component<AgentStepTimelineProps> = (props) => {
  const [expanded, setExpanded] = createSignal(false);

  const awaitingApprovalStep = () =>
    [...props.steps].reverse().find((s) => s.status === "awaiting_approval");

  const visibleStep = () => {
    const steps = props.steps;
    if (steps.length === 0) return undefined;
    const approval = awaitingApprovalStep();
    if (approval) return approval;
    if (!props.isStreaming) return undefined;
    return [...steps].reverse().find((s) => s.status === "running") ?? steps[steps.length - 1];
  };

  const isRetryNotice = () => {
    const notice = (props.statusNotice || "").toLowerCase();
    return (
      notice.includes("retrying") ||
      notice.includes("rate limit") ||
      notice.includes("provider busy") ||
      notice.includes("timed out")
    );
  };

  const activeNotice = () => {
    if (!props.isStreaming || awaitingApprovalStep()) return undefined;
    const trimmed = props.statusNotice?.trim();
    return trimmed ? trimmed : undefined;
  };

  const showCompletedSummary = () =>
    !props.isStreaming && !awaitingApprovalStep() && props.steps.length > 0;

  const totalElapsedMs = () =>
    props.steps.reduce((sum, step) => sum + (step.elapsedMs ?? 0), 0);

  const summaryLabel = () => {
    const count = props.steps.length;
    const stepText = `${count} ${count === 1 ? "step" : "steps"}`;
    const elapsed = totalElapsedMs();
    return elapsed > 0 ? `${stepText} • ${formatElapsed(elapsed)}` : stepText;
  };

  const tokenBadge = () => {
    const usage = props.tokenUsage;
    if (!usage) return undefined;
    const total = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    if (total <= 0) return undefined;
    const cached = usage.cachedTokens ?? 0;
    return cached > 0
      ? `${formatTokenCount(total)} tok (${formatTokenCount(cached)} cached)`
      : `${formatTokenCount(total)} tok`;
  };

  return (
    <Show when={visibleStep() || activeNotice() || showCompletedSummary()}>
      <div class="my-1 space-y-1 font-sans">
        <Show when={visibleStep() || activeNotice()}>
          <Show
            when={activeNotice()}
            fallback={
              <Show when={visibleStep()}>
                {(step) => {
                  const tone = () =>
                    step().status === "awaiting_approval"
                      ? "text-[#FBBF24]"
                      : step().status === "failed"
                        ? "text-[#F87171]"
                        : "text-text-muted";

                  return (
                    <div class={`flex items-center gap-1.5 text-[10px] ${tone()}`}>
                      <Show
                        when={step().status === "awaiting_approval"}
                        fallback={
                          <Show
                            when={step().status === "failed"}
                            fallback={<Loader2 size={11} class="animate-spin shrink-0" />}
                          >
                            <XCircle size={11} class="shrink-0" />
                          </Show>
                        }
                      >
                        <ShieldAlert size={11} class="shrink-0" />
                      </Show>
                      <span class="min-w-0 truncate">{step().title}</span>
                    </div>
                  );
                }}
              </Show>
            }
          >
            {(notice) => (
              <div
                class={`flex items-center gap-1.5 text-[10px] ${
                  isRetryNotice() ? "text-[#FBBF24]" : "text-text-muted"
                }`}
              >
                <Show
                  when={isRetryNotice()}
                  fallback={<Loader2 size={11} class="animate-spin shrink-0" />}
                >
                  <RefreshCw size={11} class="animate-spin shrink-0" />
                </Show>
                <span class="min-w-0 truncate">{notice()}</span>
              </div>
            )}
          </Show>

          <Show when={visibleStep()}>
            {(step) => (
              <>
                <Show when={step().status === "awaiting_approval" && step().requiresLibraryApproval}>
                  {(approval) => (
                    <div class="flex flex-wrap items-center gap-2 py-1 text-[10px] text-text-secondary">
                      <span class="text-warning-text">
                        {`Install “${approval().libraryName}”${
                          approval().matches?.[0]?.latestVersion
                            ? ` v${approval().matches[0]?.latestVersion}`
                            : ""
                        }?`}
                      </span>
                      <button
                        type="button"
                        onClick={() => props.onApproveStep?.(step().id)}
                        class="px-2 py-0.5 rounded bg-accent hover:bg-accent-hover text-accent-fg font-medium cursor-pointer transition-colors"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => props.onDenyStep?.(step().id)}
                        class="px-2 py-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover font-medium cursor-pointer transition-colors"
                      >
                        Deny
                      </button>
                    </div>
                  )}
                </Show>

                <Show when={step().status === "awaiting_approval" && step().requiresHardwareApproval}>
                  {(approval) => (
                    <div class="flex flex-wrap items-center gap-2 py-1 text-[10px] text-text-secondary">
                      <span class="text-warning-text" title={approval().reason}>
                        Confirm {approval().action}
                      </span>
                      <button
                        type="button"
                        onClick={() => props.onApproveStep?.(step().id)}
                        class="px-2 py-0.5 rounded bg-accent hover:bg-accent-hover text-accent-fg font-medium cursor-pointer transition-colors"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => props.onDenyStep?.(step().id)}
                        class="px-2 py-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover font-medium cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </Show>
              </>
            )}
          </Show>
        </Show>

        <Show when={showCompletedSummary()}>
          <div>
            <button
              type="button"
              aria-expanded={expanded()}
              onClick={() => setExpanded((prev) => !prev)}
              class="inline-flex items-center gap-1.5 text-[10px] text-text-muted hover:text-text-secondary transition-colors cursor-pointer select-none"
            >
              <Show
                when={expanded()}
                fallback={<ChevronRight size={11} class="shrink-0" />}
              >
                <ChevronDown size={11} class="shrink-0" />
              </Show>
              <span>{summaryLabel()}</span>
              <Show when={tokenBadge()}>
                {(badge) => (
                  <span class="px-1.5 py-0.5 rounded bg-bg-elevated border border-border-subtle font-mono text-[9.5px] text-text-muted">
                    {badge()}
                  </span>
                )}
              </Show>
            </button>

            <Show when={expanded()}>
              <div class="mt-1 pl-2 border-l border-border-subtle space-y-0.5">
                <For each={props.steps}>
                  {(step) => (
                    <div class="flex items-center gap-1.5 text-[10px] text-text-muted">
                      <Show
                        when={step.status === "success"}
                        fallback={
                          <Show
                            when={step.status === "awaiting_approval"}
                            fallback={
                              <Show
                                when={step.status === "running"}
                                fallback={
                                  <XCircle
                                    size={10}
                                    class={`shrink-0 ${
                                      step.status === "failed"
                                        ? "text-[#F87171]"
                                        : "text-[#FBBF24]"
                                    }`}
                                  />
                                }
                              >
                                <Loader2 size={10} class="animate-spin shrink-0" />
                              </Show>
                            }
                          >
                            <ShieldAlert size={10} class="text-[#FBBF24] shrink-0" />
                          </Show>
                        }
                      >
                        <Check size={10} class="text-[#34D399] shrink-0" />
                      </Show>
                      <span class="min-w-0 flex-1 truncate">{step.title}</span>
                      <Show when={typeof step.elapsedMs === "number"}>
                        <span class="shrink-0 font-mono tabular-nums text-[9.5px] text-text-muted">
                          {formatElapsed(step.elapsedMs!)}
                        </span>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
};
