import { onCleanup, type Accessor, type Setter } from "solid-js";
import type { OpenFileItem } from "../../components/TopBar";
import { readFileDirect, saveAsDialog, saveFileDirect } from "../../services/fs";
import { AutoSaveCoordinator, isAutoSaveEnabled } from "../../services/autoSave";
import { persistWorkspaceSession } from "../fileSessionHelpers";
import { pathMatchesTargets } from "../../services/ui/fileTabs.ts";

export interface UseFilePersistenceOptions {
  openFiles: Accessor<OpenFileItem[]>;
  setOpenFiles: Setter<OpenFileItem[]>;
  activeFileId: Accessor<string>;
  activeFilePath: Accessor<string>;
  setActiveFilePath: Setter<string>;
  activeFileName: Accessor<string>;
  setActiveFileName: Setter<string>;
  setCode: Setter<string>;
  setIsDirty: Setter<boolean>;
  applyActiveTabState: (tab: OpenFileItem, dirtyOverride?: boolean) => void;
  clearActiveState: () => void;
  getLiveCode: () => string;
  addRecent: (path: string, name: string) => void;
  addLog: (msg: string) => void;
  onAfterSave?: ((filePath: string) => void) | undefined;
}

/**
 * Manages manual saves, Save As, debounced autosave coordination, and disk sync after external changes.
 */
export function useFilePersistence(options: UseFilePersistenceOptions) {
  const autoSaver = new AutoSaveCoordinator();
  onCleanup(() => {
    autoSaver.dispose();
  });

  const performDiskSave = async (
    targetId: string,
    targetPath: string,
    content: string,
    expectedRev: number,
    silent: boolean
  ) => {
    try {
      const res = await saveFileDirect(targetPath, content);
      if (res.success) {
        const stillCurrentRev = autoSaver.getRevision(targetId) === expectedRev;
        if (stillCurrentRev && options.activeFileId() === targetId) {
          options.setIsDirty(false);
        }
        options.setOpenFiles((prev) => {
          const updatedList = prev.map((f) =>
            f.id === targetId
              ? {
                  ...f,
                  isDirty: stillCurrentRev ? false : f.isDirty,
                  content: stillCurrentRev ? content : f.content,
                }
              : f
          );
          if (stillCurrentRev) {
            persistWorkspaceSession(updatedList, options.activeFileId());
          }
          return updatedList;
        });
        if (!silent) {
          options.addRecent(targetPath, options.activeFileName());
          options.addLog(`[File] Saved: ${targetPath}`);
        }
        options.onAfterSave?.(targetPath);
      } else if (!silent) {
        options.addLog(`[File Error] Save failed: ${res.error}`);
      }
    } catch (e) {
      if (!silent) {
        options.addLog(`[File Error] Save exception: ${e}`);
      }
    }
  };

  const scheduleAutosaveForChange = (targetId: string, targetPath: string) => {
    if (isAutoSaveEnabled() && targetId && targetPath) {
      autoSaver.schedule(targetId, targetPath, (expectedRev) => {
        const latestTab = options.openFiles().find((f) => f.id === targetId);
        const latestContent =
          options.activeFileId() === targetId ? options.getLiveCode() : latestTab?.content;
        if (latestContent !== undefined) {
          void performDiskSave(targetId, targetPath, latestContent, expectedRev, true);
        }
      });
    } else if (targetId) {
      autoSaver.bumpRevision(targetId);
    }
  };

  const handleSaveAs = async () => {
    if (options.openFiles().length === 0) return;
    try {
      options.addLog("[File] Opening Save As dialog...");
      const live = options.getLiveCode();
      const res = await saveAsDialog(options.activeFileName(), live);
      if (res.success && res.path) {
        const newPath = res.path;
        const newName = res.name || "sketch.ino";
        options.setActiveFilePath(newPath);
        options.setActiveFileName(newName);
        options.setIsDirty(false);
        const updatedList = options.openFiles().map((f) =>
          f.id === options.activeFileId()
            ? { ...f, name: newName, path: newPath, isDirty: false, content: live }
            : f
        );
        options.setOpenFiles(updatedList);
        options.addRecent(newPath, newName);
        persistWorkspaceSession(updatedList, options.activeFileId());
        options.onAfterSave?.(newPath);
        options.addLog(`[File] Saved as: ${newPath}`);
      } else if (res.canceled) {
        options.addLog("[File] Save As canceled.");
      }
    } catch (e) {
      options.addLog(`[File Error] Save As failed: ${e}`);
    }
  };

  const handleSave = async () => {
    if (options.openFiles().length === 0) return;
    const targetId = options.activeFileId();
    const current = options.openFiles().find((f) => f.id === targetId);
    const currentPath = current?.path || options.activeFilePath();

    if (!currentPath) {
      return handleSaveAs();
    }

    autoSaver.cancel(targetId);
    const rev = autoSaver.bumpRevision(targetId);
    await performDiskSave(targetId, currentPath, options.getLiveCode(), rev, false);
  };

  const syncOpenFilesWithDisk = async (targetPaths?: string[]) => {
    const currentList = options.openFiles();
    if (currentList.length === 0) return;

    const nextFiles: OpenFileItem[] = [];
    let activeRemoved = false;
    const currentActiveId = options.activeFileId();

    for (const tab of currentList) {
      if (!tab.path || !pathMatchesTargets(tab.path, targetPaths)) {
        nextFiles.push(tab);
        continue;
      }

      autoSaver.cancel(tab.id);
      autoSaver.bumpRevision(tab.id);

      try {
        const res = await readFileDirect(tab.path);
        if (res.success && res.content !== undefined) {
          nextFiles.push({ ...tab, content: res.content, isDirty: false });
          if (tab.id === currentActiveId) {
            options.setCode(res.content);
            options.setIsDirty(false);
          }
        } else if (tab.id === currentActiveId) {
          activeRemoved = true;
        }
      } catch {
        nextFiles.push(tab);
      }
    }

    options.setOpenFiles(nextFiles);
    if (activeRemoved) {
      if (nextFiles.length > 0 && nextFiles[0]) {
        options.applyActiveTabState(nextFiles[0], nextFiles[0].isDirty);
      } else {
        options.clearActiveState();
      }
    }
    persistWorkspaceSession(nextFiles, options.activeFileId());
  };

  return {
    scheduleAutosaveForChange,
    handleSave,
    handleSaveAs,
    syncOpenFilesWithDisk,
  };
}
