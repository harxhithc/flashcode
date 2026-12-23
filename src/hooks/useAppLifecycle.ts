import { createEffect, createMemo, onCleanup, untrack, type Accessor, type Setter } from "solid-js";
import type { OpenFileItem } from "../components/TopBar";
import { gitFileDiff } from "../services/git";
import { createNewWindow } from "../services/hardware";
import type { ActiveTab } from "../components/Sidebar";
import type { ActiveGitDiff } from "./useAppOverlays";

export function createOnceOpened(cond: () => boolean): () => boolean {
  let opened = false;
  return createMemo(() => {
    if (cond()) opened = true;
    return opened;
  });
}

export interface AppLifecycleOptions {
  activeTab: Accessor<ActiveTab>;
  isAiOpen: Accessor<boolean>;
  isPortModalOpen: Accessor<boolean>;
  isUpdateModalOpen: Accessor<boolean>;
  isSettingsModalOpen: Accessor<boolean>;
  activeSketchDir: Accessor<string>;
  sourceRevision: Accessor<number>;
  activeGitDiff: Accessor<ActiveGitDiff | null>;
  setActiveGitDiff: Setter<ActiveGitDiff | null>;
  handleCodeChange: (newCode: string) => void;
  checkDependencies: (code: string, files?: OpenFileItem[]) => void;
}

/**
 * Manages lazy mount latches, background dependency debounce timer,
 * git diff auto-refresh, and new-window creation for the root shell.
 */
export function useAppLifecycle(options: AppLifecycleOptions) {
  let libDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  onCleanup(() => {
    if (libDebounceTimer) clearTimeout(libDebounceTimer);
  });

  let gitDiffRefreshSeq = 0;
  createEffect(() => {
    void options.sourceRevision();
    const dir = options.activeSketchDir();
    const current = untrack(() => options.activeGitDiff());
    if (!current) return;
    if (!dir || current.sketchDir !== dir) {
      options.setActiveGitDiff(null);
      return;
    }
    const seq = ++gitDiffRefreshSeq;
    void gitFileDiff(dir, current.requestPath, current.diff.staged).then((refreshed) => {
      if (seq !== gitDiffRefreshSeq) return;
      const latest = untrack(() => options.activeGitDiff());
      if (!latest || latest.requestPath !== current.requestPath || latest.diff.staged !== current.diff.staged) {
        return;
      }
      if (
        !refreshed ||
        (refreshed.originalContent === refreshed.currentContent && refreshed.hunks.length === 0)
      ) {
        options.setActiveGitDiff(null);
        return;
      }
      options.setActiveGitDiff({ ...latest, diff: refreshed });
    });
  });

  const onCodeInput = (newCode: string) => {
    options.handleCodeChange(newCode);

    if (libDebounceTimer) clearTimeout(libDebounceTimer);
    libDebounceTimer = setTimeout(() => {
      options.checkDependencies(newCode);
    }, 800);
  };

  const handleNewWindow = async (sketchPath?: string) => {
    try {
      await createNewWindow(sketchPath);
    } catch (err) {
      console.error("Failed to open new window:", err);
    }
  };

  const filesEverOpened = createOnceOpened(() => options.activeTab() === "files");
  const gitEverOpened = createOnceOpened(() => options.activeTab() === "git");
  const downloadsEverOpened = createOnceOpened(() => options.activeTab() === "downloads");
  const aiEverOpened = createOnceOpened(() => options.isAiOpen());
  const portModalEverOpened = createOnceOpened(() => options.isPortModalOpen());
  const updateModalEverOpened = createOnceOpened(() => options.isUpdateModalOpen());
  const settingsModalEverOpened = createOnceOpened(() => options.isSettingsModalOpen());

  return {
    onCodeInput,
    handleNewWindow,
    filesEverOpened,
    gitEverOpened,
    downloadsEverOpened,
    aiEverOpened,
    portModalEverOpened,
    updateModalEverOpened,
    settingsModalEverOpened,
  };
}
