import { Component, Show } from "solid-js";
import { AlertCircle, Check, ChevronDown, ChevronRight, GitBranch, MoreHorizontal, RefreshCw, X } from "lucide-solid";
import { LeftDrawerShell } from "./ui/LeftDrawerShell";
import { GitHubAuthCard } from "./shared/GitHubAuthCard";
import {
  type GitBranchInfo,
  type GitCommitGraphEntry,
  type GitRepoInfo,
  type GitStatusSummary,
  gitFetch,
  gitPull,
  gitPush,
  gitStashPop,
  gitStashPush,
  gitSync,
} from "../services/git";
import { getRepoDisplayName, getUnstagedFiles } from "../services/ui/gitStatusModel.ts";
import { useGitRepoState } from "./git/useGitRepoState";
import { useGitActions } from "./git/useGitActions";
import { GitOverflowMenu, GitRepositoriesSection } from "./git/GitRemoteMenus";
import { GitCommitBar } from "./git/GitCommitBar";
import { GitChangesSection } from "./git/GitChangesSection";
import { GitGraphSection } from "./git/GitGraphSection";

export interface GitDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  sketchDir: string;
  isVirtualSketch?: boolean;
  repoInfo: GitRepoInfo | null;
  status: GitStatusSummary | null;
  branches: GitBranchInfo[];
  graphCommits: GitCommitGraphEntry[];
  isLoading: boolean;
  statusError?: string | null;
  onRefresh: () => Promise<void> | void;
  onOpenDiff: (filePath: string, staged: boolean) => void;
  onAfterMutate?: (mutatedPath?: string) => void;
}

export const GitDrawer: Component<GitDrawerProps> = (props) => {
  const repoDisplayName = () => getRepoDisplayName(props.repoInfo?.repoRoot, props.sketchDir);
  const unstagedAll = () => getUnstagedFiles(props.status);

  const state = useGitRepoState({
    isOpen: () => props.isOpen,
    sketchDir: () => props.sketchDir,
    isVirtualSketch: () => props.isVirtualSketch,
    status: () => props.status,
    statusError: () => props.statusError,
  });

  const actions = useGitActions({
    sketchDir: () => props.sketchDir,
    status: () => props.status,
    repoDisplayName,
    githubSignedIn: () => Boolean(state.githubSession()),
    commitMessage: state.commitMessage,
    setCommitMessage: state.setCommitMessage,
    publishRepoName: state.publishRepoName,
    setPublishRepoName: state.setPublishRepoName,
    remoteUrlInput: state.remoteUrlInput,
    pendingPublishAfterRemote: state.pendingPublishAfterRemote,
    setPendingPublishAfterRemote: state.setPendingPublishAfterRemote,
    setNotice: state.setNotice,
    setShowMoreMenu: state.setShowMoreMenu,
    setShowCommitMenu: state.setShowCommitMenu,
    setShowBranchPicker: state.setShowBranchPicker,
    setShowNewBranch: state.setShowNewBranch,
    setNewBranchName: state.setNewBranchName,
    setShowRemoteInput: state.setShowRemoteInput,
    setShowPublishGithub: state.setShowPublishGithub,
    setConfirmDiscardPath: state.setConfirmDiscardPath,
    setActiveOpLabel: state.setActiveOpLabel,
    setIsSyncing: state.setIsSyncing,
    setIsGeneratingMsg: state.setIsGeneratingMsg,
    onRefresh: props.onRefresh,
    onAfterMutate: props.onAfterMutate,
  });

  const isAnyBusy = () => props.isLoading || state.isSyncing() || state.isGeneratingMsg();

  return (
    <Show when={props.isOpen}>
      <LeftDrawerShell
        isOpen={props.isOpen}
        title={state.activeOpLabel() ? `Source Control · ${state.activeOpLabel()}` : "Source Control"}
        icon={<GitBranch class="w-3.5 h-3.5 text-accent-text" />}
        onClose={props.onClose}
        headerActions={
          <Show when={state.hasRealSketchDir() && props.repoInfo?.isRepo}>
            <button
              type="button"
              onClick={() => void actions.refreshAll()}
              disabled={props.isLoading}
              class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer"
              title="Refresh"
            >
              <RefreshCw size={12} class={props.isLoading ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              onClick={() => state.setShowMoreMenu((v) => !v)}
              class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer"
              title="Views and More Actions..."
            >
              <MoreHorizontal size={14} />
            </button>
          </Show>
        }
      >
        <div class="relative flex-1 min-h-0 flex flex-col">
          <Show when={isAnyBusy()}>
            <div class="absolute top-0 left-0 right-0 h-[2px] bg-accent-tint overflow-hidden pointer-events-none z-30">
              <div class="h-full bg-accent git-progress-bar" />
            </div>
          </Show>

          <GitOverflowMenu
            isOpen={state.showMoreMenu()}
            hasUpstream={Boolean(props.status?.hasUpstream)}
            hasRemote={Boolean(props.status?.hasRemote)}
            onClose={() => state.setShowMoreMenu(false)}
            onPull={() => void actions.runAction(() => gitPull(props.sketchDir), "Pulling...")}
            onPushOrPublish={() =>
              props.status?.hasUpstream
                ? void actions.runAction(() => gitPush(props.sketchDir), "Pushing...")
                : void actions.handlePublishBranch()
            }
            onSync={() => void actions.runAction(() => gitSync(props.sketchDir), "Syncing...")}
            onFetch={() => void actions.runAction(() => gitFetch(props.sketchDir), "Fetching...")}
            onStashPush={() => void actions.runAction(() => gitStashPush(props.sketchDir), "Stashing...")}
            onStashPop={() => void actions.runAction(() => gitStashPop(props.sketchDir), "Popping stash...")}
            onEditRemote={() => {
              state.setShowMoreMenu(false);
              state.setPendingPublishAfterRemote(false);
              state.setShowRemoteInput(true);
            }}
            onAddGitignore={actions.handleAddGitignore}
          />

          <div class="flex-1 overflow-y-auto overscroll-contain flex flex-col">
            <Show when={!props.sketchDir?.trim()}>
              <p class="px-3 py-3 text-[11px] text-text-muted leading-relaxed">
                Open or save a sketch folder to use Source Control.
              </p>
            </Show>

            <Show when={props.sketchDir?.trim() && props.isVirtualSketch}>
              <p class="px-3 py-3 text-[11px] text-text-muted leading-relaxed">
                Save this example to a local folder to use Source Control.
              </p>
            </Show>

            <Show when={state.hasRealSketchDir() && props.repoInfo && !props.repoInfo.gitAvailable}>
              <div class="m-2.5 p-3 rounded bg-bg-elevated border border-border-subtle text-[11px] text-text-muted space-y-1">
                <div class="font-medium text-text-primary">Git CLI Not Found</div>
                <p class="leading-relaxed">
                  {props.repoInfo?.error || "Install Git on PATH to enable Source Control."}
                </p>
              </div>
            </Show>

            <Show when={state.hasRealSketchDir() && props.repoInfo?.gitAvailable && !props.repoInfo?.isRepo}>
              <div class="m-2.5 p-3 rounded bg-bg-elevated border border-border-subtle space-y-2.5">
                <p class="text-[11px] text-text-muted leading-relaxed">
                  The folder currently open doesn't have a Git repository. You can initialize a repository to track changes.
                </p>
                <button
                  type="button"
                  onClick={actions.handleInitRepo}
                  disabled={state.isSyncing()}
                  class="w-full py-1.5 px-3 rounded bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-[11px] transition-colors cursor-pointer disabled:opacity-50"
                >
                  Initialize Repository
                </button>
              </div>
            </Show>

            <Show when={state.hasRealSketchDir() && props.repoInfo?.gitAvailable && props.repoInfo?.isRepo && props.status}>
              {(st) => (
                <div class="flex flex-col flex-1 min-h-0">
                  <GitRepositoriesSection
                    expanded={state.reposExpanded()}
                    onToggleExpanded={() => state.setReposExpanded((v) => !v)}
                    repoDisplayName={repoDisplayName()}
                    status={st()}
                    branches={props.branches}
                    isSyncing={state.isSyncing()}
                    showBranchPicker={state.showBranchPicker()}
                    onToggleBranchPicker={() => state.setShowBranchPicker((v) => !v)}
                    onCloseBranchPicker={() => state.setShowBranchPicker(false)}
                    showNewBranch={state.showNewBranch()}
                    onOpenNewBranch={() => state.setShowNewBranch(true)}
                    newBranchName={state.newBranchName()}
                    onNewBranchNameChange={state.setNewBranchName}
                    onCheckout={(branch, create) => void actions.handleCheckout(branch, create)}
                    onSyncOrPublish={() =>
                      st().hasUpstream
                        ? void actions.runAction(() => gitSync(props.sketchDir), "Syncing...")
                        : void actions.handlePublishBranch()
                    }
                  />

                  <div class="flex-1 flex flex-col min-h-0 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => state.setChangesSectionExpanded((v) => !v)}
                      class="w-full h-6 px-2 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-text-secondary hover:bg-bg-elevated cursor-pointer shrink-0"
                    >
                      {state.changesSectionExpanded() ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>Changes</span>
                    </button>

                    <Show when={state.changesSectionExpanded()}>
                      <GitCommitBar
                        status={st()}
                        unstagedCount={unstagedAll().length}
                        commitMessage={state.commitMessage()}
                        onCommitMessageChange={state.setCommitMessage}
                        isGeneratingMsg={state.isGeneratingMsg()}
                        isSyncing={state.isSyncing()}
                        showCommitMenu={state.showCommitMenu()}
                        onToggleCommitMenu={() => state.setShowCommitMenu((v) => !v)}
                        onCloseCommitMenu={() => state.setShowCommitMenu(false)}
                        onGenerateCommitMsg={() => void actions.handleGenerateCommitMsg()}
                        onCommit={(after) => void actions.handleCommit(after)}
                        onSync={() => void actions.runAction(() => gitSync(props.sketchDir), "Syncing...")}
                        onPublishBranch={() => void actions.handlePublishBranch()}
                        showPublishGithub={state.showPublishGithub()}
                        githubLogin={state.githubSession()?.login}
                        publishRepoName={state.publishRepoName()}
                        onPublishRepoNameChange={state.setPublishRepoName}
                        onClosePublishGithub={() => state.setShowPublishGithub(false)}
                        onCreateAndPublishGithub={(priv) => void actions.handleCreateAndPublishGithub(priv)}
                        onSwitchToRemoteUrl={() => {
                          state.setShowPublishGithub(false);
                          state.setPendingPublishAfterRemote(true);
                          state.setShowRemoteInput(true);
                        }}
                        showRemoteInput={state.showRemoteInput()}
                        remoteUrlInput={state.remoteUrlInput()}
                        onRemoteUrlInputChange={state.setRemoteUrlInput}
                        pendingPublishAfterRemote={state.pendingPublishAfterRemote()}
                        onCancelRemoteInput={() => {
                          state.setShowRemoteInput(false);
                          state.setPendingPublishAfterRemote(false);
                        }}
                        onSaveRemote={() => void actions.handleSaveRemote()}
                      />

                      <GitChangesSection
                        staged={st().staged}
                        unstaged={unstagedAll()}
                        stagedExpanded={state.stagedExpanded()}
                        onToggleStagedExpanded={() => state.setStagedExpanded((v) => !v)}
                        changesExpanded={state.changesExpanded()}
                        onToggleChangesExpanded={() => state.setChangesExpanded((v) => !v)}
                        confirmDiscardPath={state.confirmDiscardPath()}
                        onSetConfirmDiscardPath={state.setConfirmDiscardPath}
                        onOpenDiff={props.onOpenDiff}
                        onStage={(paths) => void actions.handleStage(paths)}
                        onUnstage={(paths) => void actions.handleUnstage(paths)}
                        onDiscard={(path) => void actions.handleDiscard(path)}
                      />
                    </Show>
                  </div>

                  <GitGraphSection
                    expanded={state.graphExpanded()}
                    onToggleExpanded={() => state.setGraphExpanded((v) => !v)}
                    hasUpstream={st().hasUpstream}
                    commits={props.graphCommits}
                    onFetch={() => void actions.runAction(() => gitFetch(props.sketchDir), "Fetching...")}
                    onPull={() => void actions.runAction(() => gitPull(props.sketchDir), "Pulling...")}
                    onPushOrPublish={() =>
                      st().hasUpstream
                        ? void actions.runAction(() => gitPush(props.sketchDir), "Pushing...")
                        : void actions.handlePublishBranch()
                    }
                    onRefresh={() => void actions.refreshAll()}
                  />
                </div>
              )}
            </Show>
          </div>

          <Show when={state.notice()}>
            {(n) => (
              <div class="pointer-events-none absolute inset-x-2.5 bottom-2 z-20 flex justify-center">
                <div
                  role="status"
                  title={n().text}
                  class={`pointer-events-auto w-full px-2.5 py-1.5 rounded-md text-[11px] flex items-start gap-2 border backdrop-blur-md shadow-lg ${
                    n().type === "err"
                      ? "bg-bg-elevated border-border-strong text-danger-text"
                      : "bg-bg-elevated border-border-subtle text-text-primary"
                  }`}
                >
                  <Show
                    when={n().type === "err"}
                    fallback={<Check size={12} class="shrink-0 mt-0.5 text-[#10B981]" />}
                  >
                    <AlertCircle size={12} class="shrink-0 mt-0.5 text-[#EF4444]" />
                  </Show>
                  <span
                    class={`flex-1 min-w-0 leading-snug ${
                      n().type === "err" ? "break-words line-clamp-3" : "truncate"
                    }`}
                  >
                    {n().text}
                  </span>
                  <button
                    type="button"
                    onClick={() => state.setNotice(null)}
                    class="shrink-0 mt-0.5 p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
                    title="Dismiss"
                  >
                    <X size={11} />
                  </button>
                </div>
              </div>
            )}
          </Show>
        </div>

        <GitHubAuthCard variant="compact" onError={(text) => state.setNotice({ type: "err", text })} />
      </LeftDrawerShell>
    </Show>
  );
};
