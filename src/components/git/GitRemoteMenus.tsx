import { Component, For, Show } from "solid-js";
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  Link,
  RefreshCw,
  ShieldCheck,
} from "lucide-solid";
import type { GitBranchInfo, GitStatusSummary } from "../../services/git";

export interface GitOverflowMenuProps {
  isOpen: boolean;
  hasUpstream: boolean;
  hasRemote: boolean;
  onClose: () => void;
  onPull: () => void;
  onPushOrPublish: () => void;
  onSync: () => void;
  onFetch: () => void;
  onStashPush: () => void;
  onStashPop: () => void;
  onEditRemote: () => void;
  onAddGitignore: () => void;
}

export const GitOverflowMenu: Component<GitOverflowMenuProps> = (props) => (
  <Show when={props.isOpen}>
    <div class="fixed inset-0 z-30" onClick={props.onClose} />
    <div class="absolute right-2 top-1 w-48 bg-bg-elevated border border-border-subtle rounded-md shadow-2xl py-1 z-40 text-[11px] text-text-primary">
      <button
        type="button"
        onClick={props.onPull}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer flex items-center justify-between"
      >
        <span>Pull</span>
        <ArrowDown size={11} class="text-text-muted" />
      </button>
      <button
        type="button"
        onClick={props.onPushOrPublish}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer flex items-center justify-between"
      >
        <span>{props.hasUpstream ? "Push" : "Publish Branch"}</span>
        <ArrowUp size={11} class="text-text-muted" />
      </button>
      <button
        type="button"
        onClick={props.onSync}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer flex items-center justify-between"
      >
        <span>Sync Changes</span>
        <RefreshCw size={11} class="text-text-muted" />
      </button>
      <button
        type="button"
        onClick={props.onFetch}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer"
      >
        Fetch
      </button>
      <div class="my-1 border-t border-border-subtle" />
      <button
        type="button"
        onClick={props.onStashPush}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer"
      >
        Stash Changes
      </button>
      <button
        type="button"
        onClick={props.onStashPop}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer"
      >
        Pop Latest Stash
      </button>
      <div class="my-1 border-t border-border-subtle" />
      <button
        type="button"
        onClick={props.onEditRemote}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer flex items-center justify-between"
      >
        <span>{props.hasRemote ? "Edit Remote (origin)" : "Add Remote (origin)"}</span>
        <Link size={11} class="text-text-muted" />
      </button>
      <button
        type="button"
        onClick={props.onAddGitignore}
        class="w-full px-3 py-1.5 text-left hover:bg-bg-hover cursor-pointer flex items-center justify-between"
      >
        <span>Add Embedded .gitignore</span>
        <ShieldCheck size={11} class="text-text-muted" />
      </button>
    </div>
  </Show>
);

export interface GitRepositoriesSectionProps {
  expanded: boolean;
  onToggleExpanded: () => void;
  repoDisplayName: string;
  status: GitStatusSummary;
  branches: GitBranchInfo[];
  isSyncing: boolean;
  showBranchPicker: boolean;
  onToggleBranchPicker: () => void;
  onCloseBranchPicker: () => void;
  showNewBranch: boolean;
  onOpenNewBranch: () => void;
  newBranchName: string;
  onNewBranchNameChange: (value: string) => void;
  onCheckout: (branch: string, create: boolean) => void;
  onSyncOrPublish: () => void;
}

export const GitRepositoriesSection: Component<GitRepositoriesSectionProps> = (props) => (
  <div class="border-b border-border-subtle">
    <button
      type="button"
      onClick={props.onToggleExpanded}
      class="w-full h-6 px-2 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-text-secondary hover:bg-bg-elevated cursor-pointer"
    >
      {props.expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      <span>Repositories</span>
    </button>
    <Show when={props.expanded}>
      <div class="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-bg-elevated relative">
        <div class="flex items-center gap-1.5 min-w-0">
          <BookMarked size={12} class="text-text-muted shrink-0" />
          <span class="truncate text-text-primary font-medium">{props.repoDisplayName}</span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={props.onToggleBranchPicker}
            class="text-[11px] text-text-muted hover:text-text-primary cursor-pointer truncate max-w-[90px]"
            title="Switch Branch"
          >
            {props.status.branch}
            {props.status.totalChanged > 0 ? "*" : ""}
          </button>
          <button
            type="button"
            onClick={props.onSyncOrPublish}
            disabled={props.isSyncing}
            class="p-0.5 text-text-muted hover:text-text-primary cursor-pointer"
            title={props.status.hasUpstream ? "Synchronize Changes" : "Publish Branch"}
          >
            <RefreshCw size={11} class={props.isSyncing ? "animate-spin" : ""} />
          </button>
        </div>

        <Show when={props.showBranchPicker}>
          <div class="fixed inset-0 z-30" onClick={props.onCloseBranchPicker} />
          <div class="absolute right-2 top-7 w-52 bg-bg-elevated border border-border-subtle rounded-md shadow-2xl py-1 z-40 text-[11px]">
            <div class="px-2.5 py-1 text-[10px] font-semibold uppercase text-text-muted">
              Branches
            </div>
            <For each={props.branches}>
              {(b) => (
                <button
                  type="button"
                  onClick={() => props.onCheckout(b.name, false)}
                  class={`w-full px-2.5 py-1 text-left flex items-center justify-between hover:bg-bg-hover cursor-pointer ${
                    b.isCurrent ? "text-accent-text font-medium" : "text-text-primary"
                  }`}
                >
                  <span class="truncate">{b.name}</span>
                  <Show when={b.isCurrent}>
                    <Check size={11} />
                  </Show>
                </button>
              )}
            </For>
            <div class="my-1 border-t border-border-subtle" />
            <Show
              when={props.showNewBranch}
              fallback={
                <button
                  type="button"
                  onClick={props.onOpenNewBranch}
                  class="w-full px-2.5 py-1 text-left text-accent-text hover:bg-bg-hover cursor-pointer"
                >
                  + Create new branch...
                </button>
              }
            >
              <div class="px-2 py-1 flex items-center gap-1">
                <input
                  type="text"
                  value={props.newBranchName}
                  onInput={(e) => props.onNewBranchNameChange(e.currentTarget.value)}
                  placeholder="feat/name"
                  class="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-bg-canvas border border-border-subtle text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
                />
                <button
                  type="button"
                  onClick={() => props.onCheckout(props.newBranchName, true)}
                  disabled={!props.newBranchName.trim()}
                  class="px-1.5 py-0.5 rounded bg-accent text-accent-fg text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                >
                  Go
                </button>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  </div>
);
