import type { Accessor, Setter } from "solid-js";
import type { OpenFileItem } from "../../components/TopBar";
import { normalizeSlashes } from "../../services/pathUtils.ts";
import { persistWorkspaceSession } from "../fileSessionHelpers";
import { findMatchingAgentTabIndex, syncActiveTabContent } from "../../services/ui/fileTabs.ts";

export interface UseAgentFileTabsOptions {
  openFiles: Accessor<OpenFileItem[]>;
  setOpenFiles: Setter<OpenFileItem[]>;
  activeFileId: Accessor<string>;
  isDirty: Accessor<boolean>;
  setCode: Setter<string>;
  setIsDirty: Setter<boolean>;
  setActiveFilePath: Setter<string>;
  setActiveFileName: Setter<string>;
  applyActiveTabState: (tab: OpenFileItem, dirtyOverride?: boolean) => void;
  getLiveCode: () => string;
  checkDependencies: (content: string, files?: OpenFileItem[]) => void;
}

/**
 * Opens or updates editor tabs for files created or modified by Flash Agent
 * without stealing focus when companion headers/sources are added.
 */
export function useAgentFileTabs(options: UseAgentFileTabsOptions) {
  const upsertAgentFileTab = (
    fileNameOrRel: string,
    newContent: string,
    opts?: { absPath?: string; dirty?: boolean }
  ) => {
    const normRel = normalizeSlashes(fileNameOrRel).replace(/^\/+/, "");
    const dirty = opts?.dirty ?? false;
    const currentList = options.openFiles();
    const currentActiveId = options.activeFileId();

    const matchIndex = findMatchingAgentTabIndex(currentList, normRel, opts?.absPath);

    if (matchIndex >= 0) {
      const targetTab = currentList[matchIndex]!;
      const updatedTab: OpenFileItem = {
        ...targetTab,
        path: opts?.absPath || targetTab.path,
        content: newContent,
        isDirty: dirty,
      };
      const nextList = currentList.map((f, idx) => (idx === matchIndex ? updatedTab : f));
      options.setOpenFiles(nextList);
      if (targetTab.id === currentActiveId) {
        options.setCode(newContent);
        options.setIsDirty(dirty);
        if (updatedTab.path) options.setActiveFilePath(updatedTab.path);
        options.setActiveFileName(updatedTab.name);
      }
      options.checkDependencies(newContent, nextList);
      persistWorkspaceSession(nextList, currentActiveId);
      return;
    }

    const newTab: OpenFileItem = {
      id: `file-${Date.now()}-${normRel.replace(/[^a-zA-Z0-9]/g, "_")}`,
      name: normRel,
      path: opts?.absPath || "",
      content: newContent,
      isDirty: dirty,
    };
    const syncedList = syncActiveTabContent(
      currentList,
      currentActiveId,
      options.getLiveCode(),
      options.isDirty()
    );
    const nextList = [...syncedList, newTab];
    options.setOpenFiles(nextList);
    if (!currentActiveId || syncedList.length === 0) {
      options.applyActiveTabState(newTab, dirty);
    }
    options.checkDependencies(newContent, nextList);
    persistWorkspaceSession(nextList, options.activeFileId() || newTab.id);
  };

  return { upsertAgentFileTab };
}
