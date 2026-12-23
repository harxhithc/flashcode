import { Component, For, Show } from "solid-js";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Cloud, GitBranch, RefreshCw } from "lucide-solid";
import type { GitCommitGraphEntry } from "../../services/git";

export interface GitGraphSectionProps {
  expanded: boolean;
  onToggleExpanded: () => void;
  hasUpstream: boolean;
  commits: GitCommitGraphEntry[];
  onFetch: () => void;
  onPull: () => void;
  onPushOrPublish: () => void;
  onRefresh: () => void;
}

export const GitGraphSection: Component<GitGraphSectionProps> = (props) => (
  <div class="border-t border-border-subtle shrink-0">
    <div class="h-6 px-2 flex items-center justify-between hover:bg-bg-elevated">
      <button
        type="button"
        onClick={props.onToggleExpanded}
        class="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-text-secondary cursor-pointer"
      >
        {props.expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>Graph</span>
      </button>
      <div class="flex items-center gap-1 text-text-muted">
        <button
          type="button"
          onClick={props.onFetch}
          title="Fetch"
          class="p-0.5 hover:text-text-primary cursor-pointer"
        >
          <Cloud size={11} />
        </button>
        <button
          type="button"
          onClick={props.onPull}
          title="Pull"
          class="p-0.5 hover:text-text-primary cursor-pointer"
        >
          <ArrowDown size={11} />
        </button>
        <button
          type="button"
          onClick={props.onPushOrPublish}
          title={props.hasUpstream ? "Push" : "Publish Branch"}
          class="p-0.5 hover:text-text-primary cursor-pointer"
        >
          <ArrowUp size={11} />
        </button>
        <button
          type="button"
          onClick={props.onRefresh}
          title="Refresh Graph"
          class="p-0.5 hover:text-text-primary cursor-pointer"
        >
          <RefreshCw size={11} />
        </button>
      </div>
    </div>

    <Show when={props.expanded}>
      <div class="max-h-40 overflow-y-auto px-2 pb-1.5 space-y-0.5">
        <Show
          when={props.commits.length > 0}
          fallback={
            <div class="px-2 py-1.5 text-[10.5px] text-text-muted">No commits yet.</div>
          }
        >
          <For each={props.commits}>
            {(commit, idx) => (
              <div
                class="flex items-center justify-between gap-2 px-1 py-0.5 rounded hover:bg-bg-elevated text-[11px]"
                title={`${commit.hash} • ${commit.author} • ${commit.relativeTime}\n${commit.message}`}
              >
                <div class="flex items-center gap-2 min-w-0 flex-1">
                  <div class="relative flex items-center justify-center w-3 shrink-0">
                    <span
                      class={`w-2 h-2 rounded-full ${
                        idx() === 0
                          ? "border-2 border-[#3B82F6] bg-bg-surface"
                          : "bg-[#3B82F6]"
                      }`}
                    />
                  </div>
                  <span
                    class={`truncate ${
                      idx() === 0 ? "text-text-primary font-medium" : "text-text-muted"
                    }`}
                  >
                    {commit.message}
                  </span>
                </div>
                <Show when={commit.refs.length > 0}>
                  <span class="text-[10px] text-text-muted shrink-0 max-w-[80px] truncate flex items-center gap-1 leading-none">
                    <GitBranch size={10} class="shrink-0" />
                    <span class="truncate">{commit.refs[0]}</span>
                  </span>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>
    </Show>
  </div>
);
