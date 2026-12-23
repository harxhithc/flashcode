import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import {
  GIT_WORKSPACE_CHANGED_EVENT,
  type GitWorkspaceChangedEvent,
  gitCommitGraph,
  gitListBranches,
  gitRepoInfo,
  gitStatus,
  gitWatchWorkspace,
} from "../services/git";
import { getCurrentWindowLabel, listenEvent } from "../services/ipc";
import { isTauri } from "../services/utils";
import { logger } from "../services/logger";
import {
  INITIAL_SOURCE_CONTROL_SNAPSHOT,
  type SourceControlSnapshot,
  createSourceControlController,
} from "../services/sourceControlState";

export interface UseSourceControlOptions {
  sketchDir: () => string;
  isDrawerOpen: () => boolean;
}

export function useSourceControl(options: UseSourceControlOptions) {
  const [snapshot, setSnapshot] = createSignal<SourceControlSnapshot>(
    INITIAL_SOURCE_CONTROL_SNAPSHOT
  );

  const windowLabel = getCurrentWindowLabel();
  const controller = createSourceControlController({
    windowLabel,
    fetchRepoInfo: gitRepoInfo,
    fetchStatus: gitStatus,
    fetchBranches: gitListBranches,
    fetchCommitGraph: gitCommitGraph,
    watchWorkspace: gitWatchWorkspace,
    onSnapshot: (next) => setSnapshot(next),
  });

  createEffect(() => {
    controller.setSketchDir(options.sketchDir());
  });

  createEffect(() => {
    controller.setDrawerOpen(options.isDrawerOpen());
  });

  onMount(() => {
    let isDisposed = false;
    let unlistenWorkspace: (() => void) | null = null;

    if (isTauri()) {
      listenEvent<GitWorkspaceChangedEvent>(GIT_WORKSPACE_CHANGED_EVENT, (payload) => {
        if (!isDisposed && payload) {
          controller.handleWorkspaceEvent(payload);
        }
      })
        .then((unlisten) => {
          if (isDisposed) unlisten();
          else unlistenWorkspace = unlisten;
        })
        .catch((err: unknown) => {
          logger.warn("git", "Failed to subscribe to git-workspace-changed", err);
        });
    }

    const onFocus = () => controller.handleFocusRevalidate();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        controller.handleFocusRevalidate();
      }
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    onCleanup(() => {
      isDisposed = true;
      unlistenWorkspace?.();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.dispose();
    });
  });

  return {
    snapshot,
    sketchDir: () => snapshot().sketchDir,
    isVirtual: () => snapshot().isVirtual,
    repoInfo: () => snapshot().repoInfo,
    status: () => snapshot().status,
    branches: () => snapshot().branches,
    graphCommits: () => snapshot().graphCommits,
    changedCount: () => snapshot().changedCount,
    isLoading: () => snapshot().isLoading,
    error: () => snapshot().error,
    revision: () => snapshot().revision,
    refresh: (opts?: { includeDetails?: boolean; silent?: boolean }) => controller.refresh(opts),
    scheduleRefresh: (delayMs?: number, opts?: { includeDetails?: boolean; silent?: boolean }) =>
      controller.scheduleRefresh(delayMs, opts),
  };
}
