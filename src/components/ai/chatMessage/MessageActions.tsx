import { Component, For, Show } from "solid-js";
import { AlertTriangle, Check, FileDiff, RefreshCw, RotateCcw } from "lucide-solid";
import { formatElapsedMs } from "../../../services/ui/chatMessageModel";
import type { AgentAction } from "../types";

export interface MessageActionsProps {
  msgId: string;
  isFlash: boolean;
  actions?: AgentAction[] | undefined;
  checkpointId?: string | undefined;
  checkpointRestored?: boolean | undefined;
  hasReviewHandler?: boolean | undefined;
  onReviewAction?: ((msgId: string, action: AgentAction) => void) | undefined;
  onRevertCode: (action: AgentAction) => void;
  onAutoFixError: (errorText: string) => void;
  onRollbackCheckpoint?: ((msgId: string, checkpointId: string) => void) | undefined;
}

export const MessageActions: Component<MessageActionsProps> = (props) => {
  return (
    <>
      <Show when={props.actions && props.actions.length > 0}>
        <div class="mt-2 space-y-1 pt-2 border-t border-border-subtle font-sans">
          <For each={props.actions}>
            {(action) => {
              const isSuccess = () => action.status === "success";
              const isFailed = () => action.status === "failed";
              const isRunning = () => action.status === "running";

              return (
                <div class="flex items-center justify-between gap-2 py-0.5 text-[11px]">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <Show when={isRunning()}>
                      <RefreshCw size={11} class="shrink-0 animate-spin text-accent-text" />
                    </Show>
                    <Show when={isSuccess()}>
                      <Check size={11} class="shrink-0 text-[#34D399]" />
                    </Show>
                    <Show when={isFailed()}>
                      <AlertTriangle size={11} class="shrink-0 text-[#EF4444]" />
                    </Show>

                    <span
                      title={action.label}
                      class={`truncate ${
                        isFailed()
                          ? "text-[#EF4444]"
                          : isRunning()
                            ? "text-accent-text font-medium"
                            : "text-text-secondary"
                      }`}
                    >
                      {action.label}
                    </span>
                    <Show when={action.elapsed_ms}>
                      {(ms) => (
                        <span class="text-[10px] text-text-muted font-mono tabular-nums shrink-0">
                          {formatElapsedMs(ms())}
                        </span>
                      )}
                    </Show>
                  </div>

                  <div class="flex items-center gap-1.5 shrink-0">
                    <Show when={action.type === "edit_code" && action.appliedCode && props.hasReviewHandler}>
                      <button
                        type="button"
                        onClick={() => props.onReviewAction?.(props.msgId, action)}
                        class={`px-1.5 py-0.5 rounded text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                          isRunning()
                            ? "bg-accent hover:bg-accent-hover text-accent-fg"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-hover"
                        }`}
                        title="Open side-by-side Monaco Diff Review"
                      >
                        <FileDiff size={10} />
                        <span>{isRunning() ? "Review" : "Diff"}</span>
                      </button>
                    </Show>

                    <Show when={action.type === "edit_code" && isSuccess() && action.previousCode !== undefined}>
                      <button
                        type="button"
                        onClick={() => props.onRevertCode(action)}
                        class="px-1.5 py-0.5 rounded text-[10px] text-text-muted hover:text-text-primary transition-colors cursor-pointer"
                        title="Revert code before AI edit"
                      >
                        Undo
                      </button>
                    </Show>

                    <Show when={action.type === "compile" && isFailed() && action.error}>
                      <button
                        type="button"
                        onClick={() =>
                          props.onAutoFixError(
                            `The compiler returned this error:\n${action.error}\n\nPlease fix the sketch and compile again.`
                          )
                        }
                        class="px-1.5 py-0.5 rounded text-[10px] font-medium text-danger-text hover:bg-bg-hover transition-colors cursor-pointer"
                      >
                        Auto-Fix
                      </button>
                    </Show>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={props.isFlash && props.checkpointId}>
        <div class="mt-2 pt-2 border-t border-border-subtle flex items-center justify-between gap-2">
          <span
            class="text-[10px] text-text-muted truncate"
            title={`Checkpoint ${props.checkpointId}`}
          >
            {props.checkpointId!.startsWith("fs_") ? "Snapshot saved" : "Checkpoint saved"}
          </span>
          <button
            type="button"
            disabled={Boolean(props.checkpointRestored)}
            onClick={() => props.onRollbackCheckpoint?.(props.msgId, props.checkpointId!)}
            title={`Restore checkpoint ${props.checkpointId}`}
            class="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-bg-elevated hover:bg-bg-hover border border-border-subtle disabled:opacity-50 text-[10px] font-medium text-text-secondary hover:text-text-primary whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Show when={props.checkpointRestored} fallback={<RotateCcw size={10} />}>
              <Check size={10} class="text-[#34D399]" />
            </Show>
            <span>{props.checkpointRestored ? "Rolled back" : "Rollback"}</span>
          </button>
        </div>
      </Show>
    </>
  );
};
