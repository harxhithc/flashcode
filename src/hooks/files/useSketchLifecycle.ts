import type { Accessor, Setter } from "solid-js";
import type { OpenFileItem } from "../../components/TopBar";
import {
  addSketchFile,
  createSketchbookSketch,
  getAdjacentSketchFiles,
  getSketchbook,
  openFileDialog,
  readFileDirect,
  saveFileDirect,
} from "../../services/fs";
import type { BoardInfo } from "../../services/hardware";
import type { RecentFileItem } from "../../components/FileExplorerDrawer";
import type { SketchbookEntry } from "../../types/api.ts";
import { DEFAULT_SKETCH } from "../../services/sketchFiles.ts";
import { getBaseName, getDirName, joinPath, pathsEqual } from "../../services/pathUtils.ts";
import { updateState } from "../../services/update/core";
import { getErrorMessage } from "../../services/utils";
import { persistRecentSketches, persistWorkspaceSession } from "../fileSessionHelpers";
import {
  isOnlyBlankSketch,
  mergeLoadedSketchTabs,
  syncActiveTabContent,
} from "../../services/ui/fileTabs.ts";

export interface UseSketchLifecycleOptions {
  openFiles: Accessor<OpenFileItem[]>;
  setOpenFiles: Setter<OpenFileItem[]>;
  activeFileId: Accessor<string>;
  activeFilePath: Accessor<string>;
  activeFileName: Accessor<string>;
  isDirty: Accessor<boolean>;
  recentFiles: Accessor<RecentFileItem[]>;
  setRecentFiles: Setter<RecentFileItem[]>;
  addRecent: (path: string, name: string) => void;
  applyActiveTabState: (tab: OpenFileItem, dirtyOverride?: boolean) => void;
  handleSelectFileTab: (file: OpenFileItem) => void;
  restoreRawSession: () => Promise<boolean>;
  getLiveCode: () => string;
  selectedBoard: () => BoardInfo | null;
  checkDependencies: (content: string, files?: OpenFileItem[]) => void;
  addLog: (msg: string) => void;
  onAfterSave?: ((filePath: string) => void) | undefined;
}

/**
 * Handles opening sketches/files, recents management, session restoration,
 * adding companion tabs, and materializing scratch sketches into the sketchbook.
 */
export function useSketchLifecycle(options: UseSketchLifecycleOptions) {
  const openFileByPath = async (filePath: string, fileName: string, fileContent?: string) => {
    try {
      const scanRes = await getAdjacentSketchFiles(filePath);
      if (scanRes.success && scanRes.files && scanRes.files.length > 0) {
        const loadedFiles: OpenFileItem[] = scanRes.files.map((sf, idx) => {
          const rawContent: unknown = sf.content;
          const cleanContent =
            typeof rawContent === "string"
              ? rawContent
              : typeof rawContent === "object" && rawContent !== null && "content" in rawContent
                ? String((rawContent as { content?: unknown }).content ?? "")
                : "";
          return {
            id: `file-${Date.now()}-${idx}-${sf.name.replace(/[^a-zA-Z0-9]/g, "_")}`,
            name: sf.name,
            path: sf.path,
            content: cleanContent,
            isDirty: false,
          };
        });

        const targetPath = scanRes.active_file_path || filePath;
        const activeItem =
          loadedFiles.find((f) => f.path === targetPath) ||
          loadedFiles.find((f) => f.name === fileName) ||
          loadedFiles[0];
        if (!activeItem) return;

        const isWin = updateState().capabilities?.os === "windows";
        const currentList = options.openFiles();
        const firstScanFile = scanRes.files[0];
        const alreadyOpen = currentList.find((f) => pathsEqual(f.path, targetPath, isWin));
        if (
          alreadyOpen &&
          firstScanFile &&
          currentList.some((f) => pathsEqual(f.path, firstScanFile.path, isWin))
        ) {
          options.handleSelectFileTab(alreadyOpen);
          return;
        }

        const newFileList = mergeLoadedSketchTabs(currentList, loadedFiles, DEFAULT_SKETCH, isWin);
        options.setOpenFiles(newFileList);
        options.applyActiveTabState(activeItem, false);
        options.checkDependencies(activeItem.content, newFileList);
        options.addRecent(activeItem.path, activeItem.name);
        persistWorkspaceSession(newFileList, activeItem.id);
        options.addLog(
          `[Sketch] Auto-imported ${loadedFiles.length} files from ${scanRes.dir_name || "sketch"}: ${loadedFiles
            .map((f) => f.name)
            .join(", ")}`
        );
        return;
      }

      let content = fileContent;
      if (content === undefined) {
        const res = await readFileDirect(filePath);
        if (!res.success) {
          options.addLog(`[File Error] Could not read ${filePath}: ${res.error}`);
          return;
        }
        content = res.content || "";
      }

      const isWin = updateState().capabilities?.os === "windows";
      const existing = options.openFiles().find((f) => pathsEqual(f.path, filePath, isWin));
      if (existing) {
        options.handleSelectFileTab(existing);
        return;
      }

      const currentList = options.openFiles();
      const newFile: OpenFileItem = {
        id: `file-${Date.now()}`,
        name: fileName,
        path: filePath,
        content,
        isDirty: false,
      };

      if (currentList.length === 0 || isOnlyBlankSketch(currentList, DEFAULT_SKETCH)) {
        options.setOpenFiles([newFile]);
        options.applyActiveTabState(newFile, false);
        options.checkDependencies(newFile.content);
        options.addRecent(filePath, fileName);
        persistWorkspaceSession([newFile], newFile.id);
        options.addLog(`[File] Opened: ${filePath}`);
        return;
      }

      const updatedList = [
        ...syncActiveTabContent(currentList, options.activeFileId(), options.getLiveCode(), options.isDirty()),
        newFile,
      ];
      options.setOpenFiles(updatedList);
      options.applyActiveTabState(newFile, false);
      options.checkDependencies(newFile.content);
      options.addRecent(filePath, fileName);
      persistWorkspaceSession(updatedList, newFile.id);
      options.addLog(`[File] Opened: ${filePath}`);
    } catch (e) {
      options.addLog(`[File Error] ${e}`);
    }
  };

  const handleOpenFile = async () => {
    try {
      const res = await openFileDialog();
      if (res.success && res.content !== undefined && res.path) {
        await openFileByPath(res.path, res.name || "sketch.ino", res.content);
      }
    } catch (e) {
      options.addLog(`[File Error] Failed to open file: ${e}`);
    }
  };

  const handleRemoveRecent = (pathToRemove: string) => {
    const updated = options.recentFiles().filter((f) => f.path !== pathToRemove);
    options.setRecentFiles(updated);
    persistRecentSketches(updated);
  };

  const handleClearRecents = () => {
    options.setRecentFiles([]);
    persistRecentSketches([]);
  };

  const handleOpenSketchFromSketchbook = async (item: SketchbookEntry) => {
    try {
      options.addLog(`[Sketchbook] Opening sketch "${item.name}"...`);
      await openFileByPath(item.main_file, getBaseName(item.main_file) || "sketch.ino");
    } catch (e: unknown) {
      options.addLog(`[Sketchbook Error] Failed to open ${item.name}: ${getErrorMessage(e)}`);
    }
  };

  const handleAddNewTabToSketch = async (fileName: string) => {
    const cleanName = fileName.trim();
    if (!cleanName) return;

    let targetDir = "";
    const current = options.openFiles().find((f) => f.id === options.activeFileId());
    if (current?.path) {
      targetDir = getDirName(current.path);
    }
    if (!targetDir) {
      const sb = await getSketchbook();
      targetDir = sb.sketchbook_dir;
    }

    try {
      const res = await addSketchFile(targetDir, cleanName);
      if (res.success) {
        const newFile: OpenFileItem = {
          id: `file-${Date.now()}-${cleanName}`,
          name: res.name,
          path: res.path,
          content: res.content,
          isDirty: false,
        };
        const updatedList = [...options.openFiles(), newFile];
        options.setOpenFiles(updatedList);
        options.applyActiveTabState(newFile, false);
        persistWorkspaceSession(updatedList, newFile.id);
        options.onAfterSave?.(res.path);
        options.addLog(`[Sketch] Added file "${res.name}" to sketch.`);
      }
    } catch (e: unknown) {
      options.addLog(`[Sketch Error] Could not add file: ${getErrorMessage(e)}`);
    }
  };

  const restoreSession = async (): Promise<boolean> => {
    const restored = await options.restoreRawSession();
    if (!restored) return false;
    const files = options.openFiles();
    const active = files.find((f) => f.id === options.activeFileId()) || files[0];
    if (active) {
      options.checkDependencies(active.content, files);
    }
    return true;
  };

  const ensureSketchFolder = async (): Promise<{ sketchDir: string; activeFileName: string } | null> => {
    const existingActivePath = options.activeFilePath().trim();
    if (existingActivePath) {
      return {
        sketchDir: getDirName(existingActivePath),
        activeFileName: options.activeFileName() || getBaseName(existingActivePath) || "sketch.ino",
      };
    }
    const existingWithPath = options.openFiles().find((f) => f.path.trim().length > 0);
    if (existingWithPath) {
      return {
        sketchDir: getDirName(existingWithPath.path),
        activeFileName: options.activeFileName() || existingWithPath.name,
      };
    }

    try {
      const created = await createSketchbookSketch();
      if (!created.success || !created.dir_path || !created.main_file) return null;

      const liveCode = options.getLiveCode() || DEFAULT_SKETCH;
      const mainName = getBaseName(created.main_file) || `${created.name}.ino`;
      const saveMain = await saveFileDirect(created.main_file, liveCode);
      if (!saveMain.success) return null;

      const currentTabs = options.openFiles();
      const activeId = options.activeFileId();
      const updatedTabs: OpenFileItem[] = [];

      if (currentTabs.length === 0) {
        updatedTabs.push({
          id: `file-${Date.now()}-${mainName.replace(/[^a-zA-Z0-9]/g, "_")}`,
          name: mainName,
          path: created.main_file,
          content: liveCode,
          isDirty: false,
        });
      } else {
        let assignedMain = false;
        for (const tab of currentTabs) {
          const isTargetMain = tab.id === activeId || (!assignedMain && /\.ino$/i.test(tab.name));
          if (isTargetMain && !assignedMain) {
            assignedMain = true;
            updatedTabs.push({ ...tab, name: mainName, path: created.main_file, content: liveCode, isDirty: false });
          } else {
            const tabTargetPath = joinPath(created.dir_path, tab.name);
            const tabContent = tab.id === activeId ? liveCode : tab.content;
            await saveFileDirect(tabTargetPath, tabContent);
            updatedTabs.push({ ...tab, path: tabTargetPath, content: tabContent, isDirty: false });
          }
        }
      }

      const nextActive = updatedTabs.find((f) => f.path === created.main_file) || updatedTabs[0]!;
      options.setOpenFiles(updatedTabs);
      options.applyActiveTabState(nextActive, false);
      options.addRecent(created.main_file, mainName);
      persistWorkspaceSession(updatedTabs, nextActive.id);
      options.checkDependencies(nextActive.content, updatedTabs);
      options.onAfterSave?.(created.main_file);
      options.addLog(`[Sketch] Created sketchbook folder "${created.name}" at ${created.dir_path}`);
      return { sketchDir: created.dir_path, activeFileName: nextActive.name };
    } catch (e: unknown) {
      options.addLog(`[Sketch Error] Failed to initialize sketch folder: ${getErrorMessage(e)}`);
      return null;
    }
  };

  return {
    openFileByPath,
    handleOpenFile,
    handleRemoveRecent,
    handleClearRecents,
    handleOpenSketchFromSketchbook,
    handleAddNewTabToSketch,
    restoreSession,
    ensureSketchFolder,
  };
}
