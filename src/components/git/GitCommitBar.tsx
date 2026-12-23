import { Component, Show } from "solid-js";
import {
  Check,
  ChevronDown,
  CloudUpload,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-solid";
import type { GitStatusSummary } from "../../services/git";

export interface GitCommitBarProps {
  status: GitStatusSummary;
  unstagedCount: number;
  commitMessage: string;
  onCommitMessageChange: (value: string) => void;
  isGeneratingMsg: boolean;
  isSyncing: boolean;
  showCommitMenu: boolean;
  onToggleCommitMenu: () => void;
  onCloseCommitMenu: () => void;
  onGenerateCommitMsg: () => void;
  onCommit: (after?: "push" | "sync") => void;
  onSync: () => void;
  onPublishBranch: () => void;
  showPublishGithub: boolean;
  githubLogin: string | undefined;
  publishRepoName: string;
  onPublishRepoNameChange: (value: string) => void;
  onClosePublishGithub: () => void;
  onCreateAndPublishGithub: (isPrivate: boolean) => void;
  onSwitchToRemoteUrl: () => void;
  showRemoteInput: boolean;
  remoteUrlInput: string;
  onRemoteUrlInputChange: (value: string) => void;
  pendingPublishAfterRemote: boolean;
  onCancelRemoteInput: () => void;
  onSaveRemote: () => void;
}

export const GitCommitBar: Component<GitCommitBarProps> = (props) => (
  <div class="px-2.5 pb-2 pt-1 space-y-1.5 shrink-0">
    <div class="relative flex items-center bg-bg-elevated border border-border-subtle hover:border-border-strong focus-within:border-accent rounded-md px-2 py-1 gap-1.5 transition-colors">
      <input
        type="text"
        value={props.commitMessage}
        onInput={(e) => props.onCommitMessageChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            props.onCommit();
          }
        }}
        placeholder="Message (Ctrl+Enter)"
        class="flex-1 min-w-0 bg-transparent text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none"
      />
      <button
        type="button"
        onClick={props.onGenerateCommitMsg}
        disabled={props.isGeneratingMsg || props.status.totalChanged === 0}
        title="Generate Commit Message with AI"
        class="flex items-center gap-1 px-2 py-0.5 rounded bg-accent hover:bg-accent-hover text-accent-fg text-[10px] font-semibold disabled:opacity-35 cursor-pointer shrink-0"
      >
        <span>Generate</span>
        {props.isGeneratingMsg ? (
          <Loader2 size={10} class="animate-spin" />
        ) : (
          <Sparkles size={10} />
        )}
      </button>
    </div>

    <div class="relative flex items-stretch">
      <Show
        when={
          props.status.staged.length > 0 ||
          (props.status.totalChanged > 0 && props.commitMessage.trim().length > 0) ||
          (props.status.hasUpstream && props.status.ahead === 0 && props.status.behind === 0)
        }
        fallback={
          <Show
            when={!props.status.hasUpstream}
            fallback={
              <button
                type="button"
                onClick={props.onSync}
                disabled={props.isSyncing}
                class="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-l bg-accent hover:bg-accent-hover text-accent-fg text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw size={12} class={props.isSyncing ? "animate-spin" : ""} />
                <span>
                  Sync Changes
                  {props.status.behind > 0 ? ` ↓${props.status.behind}` : ""}
                  {props.status.ahead > 0 ? ` ↑${props.status.ahead}` : ""}
                </span>
              </button>
            }
          >
            <button
              type="button"
              onClick={props.onPublishBranch}
              disabled={props.isSyncing}
              class="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-l bg-accent hover:bg-accent-hover text-accent-fg text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
            >
              {props.isSyncing ? (
                <Loader2 size={12} class="animate-spin" />
              ) : (
                <CloudUpload size={12} />
              )}
              <span>Publish Branch</span>
            </button>
          </Show>
        }
      >
        <button
          type="button"
          onClick={() => props.onCommit()}
          disabled={
            props.isSyncing ||
            !props.commitMessage.trim() ||
            (props.status.staged.length === 0 && props.unstagedCount === 0)
          }
          class="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-l bg-accent hover:bg-accent-hover text-accent-fg text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
        >
          {props.isSyncing ? (
            <Loader2 size={12} class="animate-spin" />
          ) : (
            <Check size={12} />
          )}
          <span>Commit</span>
        </button>
      </Show>
      <button
        type="button"
        onClick={props.onToggleCommitMenu}
        class="px-1.5 rounded-r bg-accent hover:bg-accent-hover text-accent-fg border-l border-[#09090B]/20 cursor-pointer flex items-center justify-center"
        title="More Commit Actions"
      >
        <ChevronDown size={12} />
      </button>

      <Show when={props.showCommitMenu}>
        <div class="fixed inset-0 z-30" onClick={props.onCloseCommitMenu} />
        <div class="absolute right-0 top-8 w-44 bg-bg-elevated border border-[#323238] rounded-md shadow-2xl py-1 z-40 text-[11px] text-text-primary">
          <button
            type="button"
            disabled={!props.commitMessage.trim()}
            onClick={() => props.onCommit()}
            class="w-full px-3 py-1.5 text-left hover:bg-bg-hover disabled:opacity-40 cursor-pointer"
          >
            Commit
          </button>
          <button
            type="button"
            disabled={!props.commitMessage.trim()}
            onClick={() => props.onCommit("push")}
            class="w-full px-3 py-1.5 text-left hover:bg-bg-hover disabled:opacity-40 cursor-pointer"
          >
            Commit & Push
          </button>
          <button
            type="button"
            disabled={!props.commitMessage.trim()}
            onClick={() => props.onCommit("sync")}
            class="w-full px-3 py-1.5 text-left hover:bg-bg-hover disabled:opacity-40 cursor-pointer"
          >
            Commit & Sync
          </button>
        </div>
      </Show>
    </div>

    <Show when={props.showPublishGithub}>
      <div class="p-2.5 rounded bg-bg-elevated border border-border-subtle space-y-2 mt-1">
        <div class="flex items-center justify-between">
          <span class="text-[10px] font-semibold text-text-primary">
            Publish to GitHub (@{props.githubLogin})
          </span>
          <button
            type="button"
            onClick={props.onClosePublishGithub}
            class="text-text-muted hover:text-text-primary cursor-pointer"
          >
            <X size={11} />
          </button>
        </div>
        <input
          type="text"
          value={props.publishRepoName}
          onInput={(e) => props.onPublishRepoNameChange(e.currentTarget.value)}
          placeholder="repository-name"
          class="w-full px-2 py-1 rounded bg-bg-canvas border border-border-subtle hover:border-border-strong text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
        />
        <div class="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={!props.publishRepoName.trim() || props.isSyncing}
            onClick={() => props.onCreateAndPublishGithub(true)}
            class="flex items-center justify-center gap-1 py-1 px-2 rounded bg-accent hover:bg-accent-hover text-accent-fg text-[10px] font-semibold cursor-pointer disabled:opacity-40"
          >
            <Lock size={10} />
            <span>Private</span>
          </button>
          <button
            type="button"
            disabled={!props.publishRepoName.trim() || props.isSyncing}
            onClick={() => props.onCreateAndPublishGithub(false)}
            class="flex items-center justify-center gap-1 py-1 px-2 rounded bg-bg-hover hover:bg-border-strong text-text-primary text-[10px] font-semibold cursor-pointer disabled:opacity-40"
          >
            <Globe size={10} />
            <span>Public</span>
          </button>
        </div>
        <button
          type="button"
          onClick={props.onSwitchToRemoteUrl}
          class="text-[10px] text-text-muted hover:text-accent-text cursor-pointer"
        >
          Use existing remote URL instead →
        </button>
      </div>
    </Show>

    <Show when={props.showRemoteInput}>
      <div class="p-2 rounded bg-bg-elevated border border-border-subtle space-y-1.5 mt-1">
        <div class="text-[10px] font-medium text-text-primary">Remote 'origin' URL</div>
        <input
          type="text"
          value={props.remoteUrlInput}
          onInput={(e) => props.onRemoteUrlInputChange(e.currentTarget.value)}
          placeholder="https://github.com/user/repo.git"
          class="w-full px-2 py-1 rounded bg-bg-canvas border border-border-subtle hover:border-border-strong text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
        />
        <div class="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={props.onCancelRemoteInput}
            class="px-2 py-0.5 rounded bg-bg-hover text-[10px] text-text-secondary cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={props.onSaveRemote}
            disabled={!props.remoteUrlInput.trim() || props.isSyncing}
            class="px-2 py-0.5 rounded bg-accent text-accent-fg text-[10px] font-semibold cursor-pointer disabled:opacity-40"
          >
            {props.pendingPublishAfterRemote ? "Save & Publish" : "Save Remote"}
          </button>
        </div>
      </div>
    </Show>
  </div>
);
