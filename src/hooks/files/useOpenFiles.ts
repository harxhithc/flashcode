import { createSignal } from "solid-js";
import type { OpenFileItem } from "../../components/TopBar";
import { DEFAULT_SKETCH } from "../../services/sketchFiles.ts";
import { getDirName, pathsEqual } from "../../services/pathUtils.ts";
import { updateState } from "../../services/update/core";
import { persistWorkspaceSession } from "../fileSessionHelpers";
import {
  closeFileTab,
  closeSketchTabs,
  keepOnlyTab,
  syncActiveTabContent,
} from "../../services/ui/fileTabs.ts";

export interface UseOpenFilesOptions {
  getLiveCode: () => string;
  checkDependencies: (content: string, files?: OpenFileItem[]) => void;
  scheduleSessionPersist: (delayMs?: number) => void;
  onCodeChangeAutosave: (targetId: string, targetPath: string) => void;
  onTabsClosed?: ((remaining: OpenFileItem[], caseInsensitive: boolean) => void) | undefined;
}

/**
 * Owns open tab state, active buffer signals, and tab switching/creation/closing invariants.
 */
export function useOpenFiles(options: UseOpenFilesOptions) {
  let sketchCounter = 0;

  const [code, setCode] = createSignal("");
  const [openFiles, setOpenFiles] = createSignal<OpenFileItem[]>([]);
  const [activeFileId, setActiveFileId] = createSignal<string>("");
  const [activeFilePath, setActiveFilePath] = createSignal<string>("");
  const [activeFileName, setActiveFileName] = createSignal<string>("");
  const [isDirty, setIsDirty] = createSignal<boolean>(false);

  const advanceSketchCounter = (num: number) => {
    if (num > sketchCounter) sketchCounter = num;
  };

  const applyActiveTabState = (tab: OpenFileItem, dirtyOverride?: boolean) => {
    setActiveFileId(tab.id);
    setActiveFilePath(tab.path);
    setActiveFileName(tab.name);
    setCode(tab.content);
    setIsDirty(dirtyOverride !== undefined ? dirtyOverride : tab.isDirty);
  };

  const clearActiveState = () => {
    setOpenFiles([]);
    setActiveFileId("");
    setActiveFilePath("");
    setActiveFileName("");
    setCode("");
    setIsDirty(false);
  };

  const handleCodeChange = (newCode: string) => {
    const targetId = activeFileId();
    const current = openFiles().find((f) => f.id === targetId);
    const targetPath = current?.path || activeFilePath();

    setCode(newCode);
    setIsDirty(true);
    setOpenFiles((prev) =>
      prev.map((f) =>
        f.id === targetId ? { ...f, content: newCode, isDirty: true } : f
      )
    );
    options.scheduleSessionPersist(400);
    options.onCodeChangeAutosave(targetId, targetPath);
  };

  const handleSelectFileTab = (file: OpenFileItem) => {
    const currentId = activeFileId();
    let currentFiles = openFiles();
    if (currentId && currentId !== file.id) {
      currentFiles = syncActiveTabContent(currentFiles, currentId, options.getLiveCode(), isDirty());
      setOpenFiles(currentFiles);
    }

    applyActiveTabState(file);
    options.checkDependencies(file.content);
    persistWorkspaceSession(currentFiles, file.id);
  };

  const handleNewFile = () => {
    sketchCounter++;
    const newName = `sketch_${sketchCounter}.ino`;
    const newFile: OpenFileItem = {
      id: `sketch-${Date.now()}-${sketchCounter}`,
      name: newName,
      path: "",
      content: DEFAULT_SKETCH,
      isDirty: false,
    };

    const synced = syncActiveTabContent(openFiles(), activeFileId(), options.getLiveCode(), isDirty());
    const updatedList = [...synced, newFile];
    setOpenFiles(updatedList);
    applyActiveTabState(newFile, false);
    options.checkDependencies(newFile.content);
    persistWorkspaceSession(updatedList, newFile.id);
  };

  const isCaseInsensitive = () => updateState().capabilities?.os === "windows";

  const handleCloseFileTab = (fileToClose: OpenFileItem) => {
    const currentActiveId = activeFileId();
    const { remaining, nextActive } = closeFileTab(openFiles(), currentActiveId, fileToClose.id);

    if (!nextActive) {
      clearActiveState();
      persistWorkspaceSession([], "");
      options.onTabsClosed?.([], isCaseInsensitive());
      return;
    }

    setOpenFiles(remaining);
    if (fileToClose.id === currentActiveId) {
      applyActiveTabState(nextActive);
      options.checkDependencies(nextActive.content);
    }
    persistWorkspaceSession(remaining, nextActive.id);
    options.onTabsClosed?.(remaining, isCaseInsensitive());
  };

  const handleCloseFile = () => {
    const current = openFiles().find((f) => f.id === activeFileId());
    if (current) handleCloseFileTab(current);
  };

  const handleCloseSketch = () => {
    const currentList = openFiles();
    if (currentList.length === 0) return;
    const current = currentList.find((f) => f.id === activeFileId()) || currentList[0];
    const sketchDir = current?.path ? getDirName(current.path) : "";
    const isWin = isCaseInsensitive();
    const { remaining, nextActive } = closeSketchTabs(currentList, sketchDir, isWin);

    if (!nextActive) {
      clearActiveState();
      persistWorkspaceSession([], "");
      options.onTabsClosed?.([], isWin);
      return;
    }

    setOpenFiles(remaining);
    applyActiveTabState(nextActive);
    options.checkDependencies(nextActive.content);
    persistWorkspaceSession(remaining, nextActive.id);
    options.onTabsClosed?.(remaining, isWin);
  };

  const handleCloseAllFiles = () => {
    if (openFiles().length === 0) return;
    clearActiveState();
    persistWorkspaceSession([], "");
    options.onTabsClosed?.([], isCaseInsensitive());
  };

  const handleCloseOtherTabs = (keepFile: OpenFileItem) => {
    const { remaining, nextActive } = keepOnlyTab(keepFile);
    setOpenFiles(remaining);
    applyActiveTabState(nextActive);
    options.checkDependencies(nextActive.content);
    persistWorkspaceSession(remaining, nextActive.id);
    options.onTabsClosed?.(remaining, isCaseInsensitive());
  };

  const openStandaloneTab = (filePath: string, fileName: string, content: string) => {
    const isWin = updateState().capabilities?.os === "windows";
    const existing = openFiles().find((f) => pathsEqual(f.path, filePath, isWin));
    if (existing) {
      handleSelectFileTab(existing);
      return;
    }
    const synced = syncActiveTabContent(openFiles(), activeFileId(), options.getLiveCode(), isDirty());
    const newTab: OpenFileItem = {
      id: `file-${Date.now()}-${fileName.replace(/[^a-zA-Z0-9]/g, "_")}`,
      name: fileName,
      path: filePath,
      content,
      isDirty: false,
    };
    const nextList = [...synced, newTab];
    setOpenFiles(nextList);
    applyActiveTabState(newTab, false);
    persistWorkspaceSession(nextList, newTab.id);
  };

  return {
    code,
    setCode,
    openFiles,
    setOpenFiles,
    activeFileId,
    setActiveFileId,
    activeFilePath,
    setActiveFilePath,
    activeFileName,
    setActiveFileName,
    isDirty,
    setIsDirty,
    advanceSketchCounter,
    applyActiveTabState,
    clearActiveState,
    handleCodeChange,
    handleSelectFileTab,
    handleNewFile,
    handleCloseFileTab,
    handleCloseFile,
    handleCloseSketch,
    handleCloseAllFiles,
    handleCloseOtherTabs,
    openStandaloneTab,
  };
}
