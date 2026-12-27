import { OpenFileItem } from "../components/TopBar";
import type { BoardInfo } from "../services/hardware";
import { useSketchSession } from "./useSketchSession";
import { useOpenFiles } from "./files/useOpenFiles";
import { useFilePersistence } from "./files/useFilePersistence";
import { useSketchLifecycle } from "./files/useSketchLifecycle";
import { useAgentFileTabs } from "./files/useAgentFileTabs";

export interface FileManagerOptions {
  addLog: (msg: string) => void;
  checkDependencies: (content: string, files?: OpenFileItem[]) => void;
  selectedBoard: () => BoardInfo | null;
  getLiveCode: () => string;
  getActiveTab?: () => string | null;
  getAiViewMode?: () => "chat" | "providers" | "history";
  onAfterSave?: (filePath: string) => void;
  onTabsClosed?: (remaining: OpenFileItem[], caseInsensitive: boolean) => void;
}

export function useFileManager(options: FileManagerOptions) {
  const files = useOpenFiles({
    getLiveCode: options.getLiveCode,
    checkDependencies: options.checkDependencies,
    scheduleSessionPersist: (delayMs) => session.scheduleSessionPersist(delayMs),
    onCodeChangeAutosave: (targetId, targetPath) =>
      persistence.scheduleAutosaveForChange(targetId, targetPath),
    onTabsClosed: options.onTabsClosed,
  });

  const session = useSketchSession({
    openFiles: files.openFiles,
    activeFileId: files.activeFileId,
    isDirty: files.isDirty,
    getLiveCode: options.getLiveCode,
    ...(options.getActiveTab ? { getActiveTab: options.getActiveTab } : {}),
    ...(options.getAiViewMode ? { getAiViewMode: options.getAiViewMode } : {}),
    setOpenFiles: files.setOpenFiles,
    applyActiveTabState: files.applyActiveTabState,
    onSketchCounterAdvance: files.advanceSketchCounter,
  });

  const persistence = useFilePersistence({
    openFiles: files.openFiles,
    setOpenFiles: files.setOpenFiles,
    activeFileId: files.activeFileId,
    activeFilePath: files.activeFilePath,
    setActiveFilePath: files.setActiveFilePath,
    activeFileName: files.activeFileName,
    setActiveFileName: files.setActiveFileName,
    setCode: files.setCode,
    setIsDirty: files.setIsDirty,
    applyActiveTabState: files.applyActiveTabState,
    clearActiveState: files.clearActiveState,
    getLiveCode: options.getLiveCode,
    addRecent: session.addRecent,
    addLog: options.addLog,
    onAfterSave: options.onAfterSave,
  });

  const lifecycle = useSketchLifecycle({
    openFiles: files.openFiles,
    setOpenFiles: files.setOpenFiles,
    activeFileId: files.activeFileId,
    activeFilePath: files.activeFilePath,
    activeFileName: files.activeFileName,
    isDirty: files.isDirty,
    recentFiles: session.recentFiles,
    setRecentFiles: session.setRecentFiles,
    addRecent: session.addRecent,
    applyActiveTabState: files.applyActiveTabState,
    handleSelectFileTab: files.handleSelectFileTab,
    restoreRawSession: session.restoreSession,
    getLiveCode: options.getLiveCode,
    selectedBoard: options.selectedBoard,
    checkDependencies: options.checkDependencies,
    addLog: options.addLog,
    onAfterSave: options.onAfterSave,
  });

  const agentTabs = useAgentFileTabs({
    openFiles: files.openFiles,
    setOpenFiles: files.setOpenFiles,
    activeFileId: files.activeFileId,
    isDirty: files.isDirty,
    setCode: files.setCode,
    setIsDirty: files.setIsDirty,
    setActiveFilePath: files.setActiveFilePath,
    setActiveFileName: files.setActiveFileName,
    applyActiveTabState: files.applyActiveTabState,
    getLiveCode: options.getLiveCode,
    checkDependencies: options.checkDependencies,
  });

  return {
    code: files.code,
    setCode: files.setCode,
    openFiles: files.openFiles,
    setOpenFiles: files.setOpenFiles,
    activeFileId: files.activeFileId,
    setActiveFileId: files.setActiveFileId,
    activeFilePath: files.activeFilePath,
    setActiveFilePath: files.setActiveFilePath,
    activeFileName: files.activeFileName,
    setActiveFileName: files.setActiveFileName,
    isDirty: files.isDirty,
    setIsDirty: files.setIsDirty,
    recentFiles: session.recentFiles,
    setRecentFiles: session.setRecentFiles,
    addRecent: session.addRecent,
    handleCodeChange: files.handleCodeChange,
    handleSelectFileTab: files.handleSelectFileTab,
    handleNewFile: files.handleNewFile,
    handleOpenFile: lifecycle.handleOpenFile,
    openFileByPath: lifecycle.openFileByPath,
    openStandaloneTab: files.openStandaloneTab,
    handleCloseFileTab: files.handleCloseFileTab,
    handleCloseFile: files.handleCloseFile,
    handleCloseSketch: files.handleCloseSketch,
    handleCloseAllFiles: files.handleCloseAllFiles,
    handleCloseOtherTabs: files.handleCloseOtherTabs,
    handleSave: persistence.handleSave,
    handleSaveAs: persistence.handleSaveAs,
    handleRemoveRecent: lifecycle.handleRemoveRecent,
    handleClearRecents: lifecycle.handleClearRecents,
    handleOpenSketchFromSketchbook: lifecycle.handleOpenSketchFromSketchbook,
    handleAddNewTabToSketch: lifecycle.handleAddNewTabToSketch,
    restoreSession: lifecycle.restoreSession,
    scheduleSessionPersist: session.scheduleSessionPersist,
    flushHotExitSession: session.flushHotExitSession,
    syncOpenFilesWithDisk: persistence.syncOpenFilesWithDisk,
    ensureSketchFolder: lifecycle.ensureSketchFolder,
    upsertAgentFileTab: agentTabs.upsertAgentFileTab,
  };
}
