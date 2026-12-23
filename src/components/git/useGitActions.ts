import type { Accessor, Setter } from "solid-js";
import {
  type GitStatusSummary,
  generateCommitMessage,
  gitAddRemote,
  gitCheckoutBranch,
  gitCommit,
  gitDiscardFile,
  gitEnsureGitignore,
  gitInitRepo,
  gitPublishBranch,
  gitPublishToGitHub,
  gitPush,
  gitStageFiles,
  gitStagedDiffText,
  gitSync,
  gitUnstageFiles,
} from "../../services/git";
import { getErrorMessage } from "../../services/utils";
import { getUnstagedFiles, splitGitFileName } from "../../services/ui/gitStatusModel.ts";

export interface UseGitActionsOptions {
  sketchDir: Accessor<string>;
  status: Accessor<GitStatusSummary | null>;
  repoDisplayName: () => string;
  githubSignedIn: () => boolean;
  commitMessage: Accessor<string>;
  setCommitMessage: Setter<string>;
  publishRepoName: Accessor<string>;
  setPublishRepoName: Setter<string>;
  remoteUrlInput: Accessor<string>;
  pendingPublishAfterRemote: Accessor<boolean>;
  setPendingPublishAfterRemote: Setter<boolean>;
  setNotice: Setter<{ type: "ok" | "err"; text: string } | null>;
  setShowMoreMenu: Setter<boolean>;
  setShowCommitMenu: Setter<boolean>;
  setShowBranchPicker: Setter<boolean>;
  setShowNewBranch: Setter<boolean>;
  setNewBranchName: Setter<string>;
  setShowRemoteInput: Setter<boolean>;
  setShowPublishGithub: Setter<boolean>;
  setConfirmDiscardPath: Setter<string | null>;
  setActiveOpLabel: Setter<string | null>;
  setIsSyncing: Setter<boolean>;
  setIsGeneratingMsg: Setter<boolean>;
  onRefresh: () => Promise<void> | void;
  onAfterMutate?: ((mutatedPath?: string) => void) | undefined;
}

/**
 * Encapsulates all mutating Git actions and AI commit-message generation for GitDrawer.
 */
export function useGitActions(options: UseGitActionsOptions) {
  const refreshAll = async () => {
    await options.onRefresh();
  };

  const runAction = async (
    fn: () => Promise<string | void>,
    label = "Working...",
    refreshAfter = true,
    mutatedPath?: string
  ) => {
    options.setNotice(null);
    options.setShowMoreMenu(false);
    options.setShowCommitMenu(false);
    options.setActiveOpLabel(label);
    options.setIsSyncing(true);
    try {
      const msg = await fn();
      if (refreshAfter) {
        await refreshAll();
        options.onAfterMutate?.(mutatedPath);
      }
      if (typeof msg === "string" && msg.trim()) {
        options.setNotice({ type: "ok", text: msg });
      }
    } catch (err: unknown) {
      options.setNotice({ type: "err", text: getErrorMessage(err) });
    } finally {
      options.setIsSyncing(false);
      options.setActiveOpLabel(null);
    }
  };

  const handleInitRepo = () =>
    void runAction(async () => {
      await gitInitRepo(options.sketchDir());
      return "Initialized Git repository with embedded .gitignore.";
    }, "Initializing...");

  const handleAddGitignore = () =>
    void runAction(async () => {
      const updated = await gitEnsureGitignore(options.sketchDir());
      return updated
        ? "Added embedded rules to .gitignore."
        : ".gitignore already contains embedded rules.";
    }, "Updating .gitignore...");

  const handleStage = async (paths: string[]) => {
    options.setNotice(null);
    try {
      await gitStageFiles(options.sketchDir(), paths);
      await refreshAll();
    } catch (err: unknown) {
      options.setNotice({ type: "err", text: getErrorMessage(err) });
    }
  };

  const handleUnstage = async (paths: string[]) => {
    options.setNotice(null);
    try {
      await gitUnstageFiles(options.sketchDir(), paths);
      await refreshAll();
    } catch (err: unknown) {
      options.setNotice({ type: "err", text: getErrorMessage(err) });
    }
  };

  const handleDiscard = async (path: string) => {
    options.setConfirmDiscardPath(null);
    await runAction(
      async () => {
        await gitDiscardFile(options.sketchDir(), path);
        return `Discarded ${splitGitFileName(path).name}`;
      },
      "Discarding...",
      true,
      path
    );
  };

  const handleGenerateCommitMsg = async () => {
    options.setNotice(null);
    options.setIsGeneratingMsg(true);
    options.setActiveOpLabel("Generating message...");
    try {
      let diff = await gitStagedDiffText(options.sketchDir());
      if (!diff.trim()) {
        const unstaged = getUnstagedFiles(options.status());
        if (unstaged.length > 0) {
          await gitStageFiles(
            options.sketchDir(),
            unstaged.map((u) => u.path)
          );
          await refreshAll();
          diff = await gitStagedDiffText(options.sketchDir());
        }
      }
      const res = await generateCommitMessage(diff);
      if (res.error) {
        options.setNotice({ type: "err", text: res.error });
      } else if (res.message) {
        options.setCommitMessage(res.message);
      }
    } catch (err: unknown) {
      options.setNotice({ type: "err", text: getErrorMessage(err) });
    } finally {
      options.setIsGeneratingMsg(false);
      options.setActiveOpLabel(null);
    }
  };

  const handleCommit = async (after?: "push" | "sync") => {
    const msg = options.commitMessage().trim();
    if (!msg) return;
    await runAction(async () => {
      const st = options.status();
      const unstaged = getUnstagedFiles(st);
      if ((st?.staged.length ?? 0) === 0 && unstaged.length > 0) {
        await gitStageFiles(
          options.sketchDir(),
          unstaged.map((f) => f.path)
        );
      }
      await gitCommit(options.sketchDir(), msg);
      options.setCommitMessage("");
      if (after === "push") {
        if (st?.hasUpstream) {
          return await gitPush(options.sketchDir());
        }
        return await gitPublishBranch(options.sketchDir());
      }
      if (after === "sync") {
        return await gitSync(options.sketchDir());
      }
      return "Committed changes.";
    }, after ? "Committing & syncing..." : "Committing...");
  };

  const handlePublishBranch = async () => {
    const st = options.status();
    if (st && !st.hasRemote) {
      if (options.githubSignedIn()) {
        options.setPublishRepoName(options.repoDisplayName());
        options.setShowRemoteInput(false);
        options.setShowPublishGithub(true);
        return;
      }
      options.setPendingPublishAfterRemote(true);
      options.setShowRemoteInput(true);
      return;
    }
    await runAction(() => gitPublishBranch(options.sketchDir()), "Publishing...");
  };

  const handleCreateAndPublishGithub = async (isPrivate: boolean) => {
    const name = options.publishRepoName().trim();
    if (!name) return;
    options.setShowPublishGithub(false);
    await runAction(
      () => gitPublishToGitHub(options.sketchDir(), name, isPrivate),
      "Publishing to GitHub..."
    );
  };

  const handleSaveRemote = async () => {
    const url = options.remoteUrlInput().trim();
    if (!url) return;
    const shouldPublish = options.pendingPublishAfterRemote();
    options.setShowRemoteInput(false);
    options.setPendingPublishAfterRemote(false);
    await runAction(
      async () => {
        await gitAddRemote(options.sketchDir(), "origin", url);
        if (shouldPublish) {
          return await gitPublishBranch(options.sketchDir());
        }
        return "Configured remote 'origin'.";
      },
      shouldPublish ? "Publishing..." : "Saving remote..."
    );
  };

  const handleCheckout = async (branch: string, create = false) => {
    options.setShowBranchPicker(false);
    options.setShowNewBranch(false);
    options.setNewBranchName("");
    await runAction(async () => {
      await gitCheckoutBranch(options.sketchDir(), branch, create);
      return `Switched to '${branch}'.`;
    }, "Switching branch...");
  };

  return {
    refreshAll,
    runAction,
    handleInitRepo,
    handleAddGitignore,
    handleStage,
    handleUnstage,
    handleDiscard,
    handleGenerateCommitMsg,
    handleCommit,
    handlePublishBranch,
    handleCreateAndPublishGithub,
    handleSaveRemote,
    handleCheckout,
  };
}
