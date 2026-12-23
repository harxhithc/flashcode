import { Component, For, Show } from "solid-js";
import { ChevronDown, ChevronRight, FileCode2, Minus, Plus, RotateCcw } from "lucide-solid";
import type { GitFileEntry } from "../../services/git";
import {
  getGitFileExtColor,
  getGitStatusColor,
  splitGitFileName,
} from "../../services/ui/gitStatusModel.ts";

export interface GitChangesSectionProps {
  staged: GitFileEntry[];
  unstaged: GitFileEntry[];
  stagedExpanded: boolean;
  onToggleStagedExpanded: () => void;
  changesExpanded: boolean;
  onToggleChangesExpanded: () => void;
  confirmDiscardPath: string | null;
  onSetConfirmDiscardPath: (path: string | null) => void;
  onOpenDiff: (filePath: string, staged: boolean) => void;
  onStage: (paths: string[]) => void;
  onUnstage: (paths: string[]) => void;
  onDiscard: (path: string) => void;
}

export const GitChangesSection: Component<GitChangesSectionProps> = (props) => (
  <div class="flex-1 overflow-y-auto px-1 space-y-1">
    <Show when={props.staged.length > 0}>
      <div>
        <div class="flex items-center justify-between px-2 py-0.5 group hover:bg-bg-elevated rounded">
          <button
            type="button"
            onClick={props.onToggleStagedExpanded}
            class="flex items-center gap-1 text-[11px] text-text-secondary cursor-pointer"
          >
            {props.stagedExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            <span>Staged Changes</span>
          </button>
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => props.onUnstage(props.staged.map((f) => f.path))}
              class="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-text-primary cursor-pointer"
              title="Unstage All Changes"
            >
              <Minus size={11} />
            </button>
            <span class="px-1.5 min-w-[18px] text-center rounded-full bg-bg-hover text-[10px] font-medium text-text-secondary">
              {props.staged.length}
            </span>
          </div>
        </div>
        <Show when={props.stagedExpanded}>
          <For each={props.staged}>
            {(f) => {
              const parts = splitGitFileName(f.path);
              return (
                <div class="flex items-center justify-between gap-1 pl-5 pr-2 py-0.5 rounded hover:bg-bg-elevated group text-[12px]">
                  <button
                    type="button"
                    onClick={() => props.onOpenDiff(f.path, true)}
                    class="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                    title={f.path}
                  >
                    <FileCode2 size={13} class={`${getGitFileExtColor(parts.name)} shrink-0`} />
                    <span class="truncate text-text-primary">{parts.name}</span>
                    <Show when={parts.dir}>
                      <span class="truncate text-[10.5px] text-text-muted">{parts.dir}</span>
                    </Show>
                  </button>
                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => props.onUnstage([f.path])}
                      class="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-text-primary cursor-pointer"
                      title="Unstage Changes"
                    >
                      <Minus size={11} />
                    </button>
                    <span
                      class={`text-[11px] font-semibold w-3 text-center ${getGitStatusColor(f.status)}`}
                    >
                      {f.status}
                    </span>
                  </div>
                </div>
              );
            }}
          </For>
        </Show>
      </div>
    </Show>

    <div>
      <div class="flex items-center justify-between px-2 py-0.5 group hover:bg-bg-elevated rounded">
        <button
          type="button"
          onClick={props.onToggleChangesExpanded}
          class="flex items-center gap-1 text-[11px] text-text-secondary cursor-pointer"
        >
          {props.changesExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>Changes</span>
        </button>
        <div class="flex items-center gap-1.5">
          <Show when={props.unstaged.length > 0}>
            <button
              type="button"
              onClick={() => props.onStage(props.unstaged.map((f) => f.path))}
              class="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-text-primary cursor-pointer"
              title="Stage All Changes"
            >
              <Plus size={11} />
            </button>
          </Show>
          <span class="px-1.5 min-w-[18px] text-center rounded-full bg-bg-hover text-[10px] font-medium text-text-secondary">
            {props.unstaged.length}
          </span>
        </div>
      </div>

      <Show when={props.changesExpanded}>
        <Show when={props.unstaged.length === 0 && props.staged.length === 0}>
          <div class="pl-5 pr-2 py-1.5 text-[11px] text-text-muted">
            No changes in working tree.
          </div>
        </Show>

        <For each={props.unstaged}>
          {(f) => {
            const parts = splitGitFileName(f.path);
            return (
              <div class="space-y-1">
                <div class="flex items-center justify-between gap-1 pl-5 pr-2 py-0.5 rounded hover:bg-bg-elevated group text-[12px]">
                  <button
                    type="button"
                    onClick={() => props.onOpenDiff(f.path, false)}
                    class="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                    title={f.path}
                  >
                    <FileCode2 size={13} class={`${getGitFileExtColor(parts.name)} shrink-0`} />
                    <span class="truncate text-text-primary">{parts.name}</span>
                    <Show when={parts.dir}>
                      <span class="truncate text-[10.5px] text-text-muted">{parts.dir}</span>
                    </Show>
                  </button>
                  <div class="flex items-center gap-1 shrink-0">
                    <Show
                      when={props.confirmDiscardPath === f.path}
                      fallback={
                        <button
                          type="button"
                          onClick={() => props.onSetConfirmDiscardPath(f.path)}
                          class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 p-0.5 text-text-muted hover:text-[#EF4444] cursor-pointer"
                          title={`Discard changes to ${parts.name}`}
                          aria-label={`Discard changes to ${parts.name}`}
                        >
                          <RotateCcw size={11} />
                        </button>
                      }
                    >
                      <span class="flex items-center gap-1 bg-bg-elevated border border-rose-500/40 rounded px-1.5 py-0.5">
                        <button
                          type="button"
                          onClick={() => props.onDiscard(f.path)}
                          class="text-[10px] font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
                        >
                          Discard
                        </button>
                        <span class="text-border-subtle">·</span>
                        <button
                          type="button"
                          onClick={() => props.onSetConfirmDiscardPath(null)}
                          class="text-[10px] text-text-muted hover:text-text-primary cursor-pointer"
                        >
                          Cancel
                        </button>
                      </span>
                    </Show>
                    <button
                      type="button"
                      onClick={() => props.onStage([f.path])}
                      class="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-text-primary cursor-pointer"
                      title="Stage Changes"
                    >
                      <Plus size={11} />
                    </button>
                    <span
                      class={`text-[11px] font-semibold w-3 text-center ${getGitStatusColor(f.status)}`}
                    >
                      {f.status === "?" ? "U" : f.status}
                    </span>
                  </div>
                </div>
              </div>
            );
          }}
        </For>
      </Show>
    </div>
  </div>
);
