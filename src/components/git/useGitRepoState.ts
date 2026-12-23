import { createEffect, createSignal, type Accessor } from "solid-js";
import type { GitStatusSummary } from "../../services/git";
import { refreshGitHubSession, useGitHubSession } from "../../services/githubAuth";

export interface UseGitRepoStateOptions {
  isOpen: Accessor<boolean>;
  sketchDir: Accessor<string>;
  isVirtualSketch: Accessor<boolean | undefined>;
  status: Accessor<GitStatusSummary | null>;
  statusError: Accessor<string | null | undefined>;
}

/**
 * Owns GitDrawer UI state, menu visibility, section expansion toggles,
 * and synchronization effects (directory reset, remote seed, error notice, auto-dismiss).
 */
export function useGitRepoState(options: UseGitRepoStateOptions) {
  const [isSyncing, setIsSyncing] = createSignal(false);
  const [isGeneratingMsg, setIsGeneratingMsg] = createSignal(false);
  const [activeOpLabel, setActiveOpLabel] = createSignal<string | null>(null);
  const [commitMessage, setCommitMessage] = createSignal("");
  const [notice, setNotice] = createSignal<{ type: "ok" | "err"; text: string } | null>(null);

  const [showMoreMenu, setShowMoreMenu] = createSignal(false);
  const [showCommitMenu, setShowCommitMenu] = createSignal(false);
  const [showBranchPicker, setShowBranchPicker] = createSignal(false);
  const [showNewBranch, setShowNewBranch] = createSignal(false);
  const [newBranchName, setNewBranchName] = createSignal("");
  const [showRemoteInput, setShowRemoteInput] = createSignal(false);
  const [showPublishGithub, setShowPublishGithub] = createSignal(false);
  const [publishRepoName, setPublishRepoName] = createSignal("");
  const [remoteUrlInput, setRemoteUrlInput] = createSignal("");
  const [pendingPublishAfterRemote, setPendingPublishAfterRemote] = createSignal(false);

  const [reposExpanded, setReposExpanded] = createSignal(true);
  const [changesSectionExpanded, setChangesSectionExpanded] = createSignal(true);
  const [stagedExpanded, setStagedExpanded] = createSignal(true);
  const [changesExpanded, setChangesExpanded] = createSignal(true);
  const [graphExpanded, setGraphExpanded] = createSignal(true);
  const [confirmDiscardPath, setConfirmDiscardPath] = createSignal<string | null>(null);

  const githubSession = useGitHubSession();

  const hasRealSketchDir = () =>
    Boolean(options.sketchDir()?.trim()) && !options.isVirtualSketch();

  let lastObservedDir = "";
  createEffect(() => {
    const dir = options.sketchDir()?.trim() || "";
    if (dir !== lastObservedDir) {
      lastObservedDir = dir;
      setCommitMessage("");
      setRemoteUrlInput("");
      setPublishRepoName("");
      setPendingPublishAfterRemote(false);
      setShowMoreMenu(false);
      setShowCommitMenu(false);
      setShowBranchPicker(false);
      setShowNewBranch(false);
      setNewBranchName("");
      setShowRemoteInput(false);
      setShowPublishGithub(false);
      setConfirmDiscardPath(null);
      setNotice(null);
    }
  });

  createEffect(() => {
    const remoteUrl = options.status()?.remoteUrl;
    if (remoteUrl && !remoteUrlInput()) {
      setRemoteUrlInput(remoteUrl);
    }
  });

  createEffect(() => {
    const err = options.statusError();
    if (err) {
      setNotice({ type: "err", text: err });
    }
  });

  createEffect(() => {
    if (options.isOpen()) {
      void refreshGitHubSession();
    }
  });

  createEffect(() => {
    const n = notice();
    if (n?.type === "ok") {
      const timer = setTimeout(() => setNotice(null), 2800);
      return () => clearTimeout(timer);
    }
    return undefined;
  });

  return {
    isSyncing,
    setIsSyncing,
    isGeneratingMsg,
    setIsGeneratingMsg,
    activeOpLabel,
    setActiveOpLabel,
    commitMessage,
    setCommitMessage,
    notice,
    setNotice,
    showMoreMenu,
    setShowMoreMenu,
    showCommitMenu,
    setShowCommitMenu,
    showBranchPicker,
    setShowBranchPicker,
    showNewBranch,
    setShowNewBranch,
    newBranchName,
    setNewBranchName,
    showRemoteInput,
    setShowRemoteInput,
    showPublishGithub,
    setShowPublishGithub,
    publishRepoName,
    setPublishRepoName,
    remoteUrlInput,
    setRemoteUrlInput,
    pendingPublishAfterRemote,
    setPendingPublishAfterRemote,
    reposExpanded,
    setReposExpanded,
    changesSectionExpanded,
    setChangesSectionExpanded,
    stagedExpanded,
    setStagedExpanded,
    changesExpanded,
    setChangesExpanded,
    graphExpanded,
    setGraphExpanded,
    confirmDiscardPath,
    setConfirmDiscardPath,
    githubSession,
    hasRealSketchDir,
  };
}
