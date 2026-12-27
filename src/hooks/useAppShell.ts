import { getDirName } from "../services/pathUtils.ts";
import { getActiveLibraryDownloadBlocker } from "../services/compiler.ts";
import { useGlobalShortcuts } from "./useGlobalShortcuts";
import { useCompilerPipeline } from "./useCompilerPipeline";
import { useFileManager } from "./useFileManager";
import { useHardwareSelection } from "./useHardwareSelection";
import { useSketchDiagnostics } from "./useSketchDiagnostics";
import { useSourceControl } from "./useSourceControl";
import { useAppOverlays } from "./useAppOverlays";
import { useAppLifecycle } from "./useAppLifecycle";
import { useAppActions } from "./useAppActions";
import { useWorkspaceLifecycle } from "./useWorkspaceLifecycle";

/**
 * Wires the root IDE shell hooks together while preserving signal ownership,
 * lazy getter closures, and initialization order.
 */
export function useAppShell(getEditorValue: () => string | null) {
  const overlays = useAppOverlays();
  const getLiveCode = (): string => getEditorValue() ?? fileManager.code();
  const activeSketchDir = () => {
    const p = fileManager.activeFilePath().trim();
    return p ? getDirName(p) : "";
  };

  const workspace = useWorkspaceLifecycle({
    isCompiling: () => compiler.isCompiling(),
    isUploading: () => compiler.isUploading(),
    onUploadCloseBlocked: () => {
      compiler.setIsConsoleOpen(true);
      compiler.addLog(
        "[Safety Guard] Window close blocked while firmware upload is in progress. Please wait for flashing to finish."
      );
    },
    flushHotExitSession: () => fileManager.flushHotExitSession(),
    openFileByPath: (fp, fn) => fileManager.openFileByPath(fp, fn),
    restoreSession: () => fileManager.restoreSession(),
  });

  const fileManager = useFileManager({
    addLog: (msg) => compiler.addLog(msg),
    checkDependencies: (code, files) => diagnostics.checkDependencies(code, files),
    selectedBoard: () => hardware.selectedBoard(),
    getLiveCode,
    getActiveTab: workspace.activeTab,
    getAiViewMode: workspace.aiViewMode,
    onAfterSave: () => {
      sourceControl.scheduleRefresh(40, { silent: true });
      diagnostics.schedulePinScan(50, true);
    },
    onTabsClosed: (remaining, caseInsensitive) =>
      compiler.cancelUploadIfOwnerClosed(remaining, caseInsensitive),
  });

  const hardware = useHardwareSelection({
    code: () => fileManager.code(),
    openFiles: () => fileManager.openFiles(),
    activeFileId: () => fileManager.activeFileId(),
    activeSketchDir,
    isCompiling: () => compiler.isCompiling(),
    isUploading: () => compiler.isUploading(),
    addLog: (msg) => compiler.addLog(msg),
    setActiveError: overlays.setActiveError,
    openBoardsTab: () => workspace.updateActiveTab("boards"),
  });

  const diagnostics = useSketchDiagnostics({
    code: () => fileManager.code(),
    openFiles: () => fileManager.openFiles(),
    activeFileId: () => fileManager.activeFileId(),
    activeFilePath: () => fileManager.activeFilePath(),
    isDirty: () => fileManager.isDirty(),
    activeSketchDir,
    activeTab: workspace.activeTab,
    selectedBoard: hardware.selectedBoard,
    selectedBoardOptions: hardware.selectedBoardOptions,
    isCompiling: () => compiler.isCompiling(),
    addLog: (msg) => compiler.addLog(msg),
    setIsConsoleOpen: (open) => compiler.setIsConsoleOpen(open),
    onProfileExported: () => sourceControl.scheduleRefresh(40, { silent: true }),
    onLibraryInstalled: (installedName, requestedName) => {
      const err = overlays.activeError();
      if (err?.action_kind === "install_library") {
        const targetLower = (err.action_target || "").toLowerCase();
        if (
          !targetLower ||
          targetLower === installedName.toLowerCase() ||
          targetLower === requestedName.toLowerCase()
        ) {
          overlays.setActiveError(null);
        }
      }
    },
  });

  const sourceControl = useSourceControl({
    sketchDir: activeSketchDir,
    isDrawerOpen: () => workspace.activeTab() === "git",
  });

  const compiler = useCompilerPipeline({
    getLiveCode,
    openFiles: fileManager.openFiles,
    activeFileId: fileManager.activeFileId,
    selectedBoard: hardware.selectedBoard,
    selectedPort: hardware.selectedPort,
    boardOptions: hardware.selectedBoardOptions,
    setIsPortModalOpen: overlays.setIsPortModalOpen,
    setActiveError: overlays.setActiveError,
    onRequestOtaPassword: overlays.requestOtaPassword,
    onMissingHeaderDetected: () => {
      void diagnostics.checkDependencies(fileManager.code());
    },
    getActiveLibraryDownload: () =>
      getActiveLibraryDownloadBlocker(
        diagnostics.autoInstallingLib(),
        diagnostics.isInstallingLib(),
        diagnostics.missingLibs()
      ),
  });

  const lifecycle = useAppLifecycle({
    activeTab: workspace.activeTab,
    isAiOpen: workspace.isAiOpen,
    isPortModalOpen: overlays.isPortModalOpen,
    isUpdateModalOpen: overlays.isUpdateModalOpen,
    isSettingsModalOpen: overlays.isSettingsModalOpen,
    activeSketchDir,
    sourceRevision: sourceControl.revision,
    activeGitDiff: overlays.activeGitDiff,
    setActiveGitDiff: overlays.setActiveGitDiff,
    handleCodeChange: fileManager.handleCodeChange,
    checkDependencies: diagnostics.checkDependencies,
  });

  const actions = useAppActions({
    activeTab: workspace.activeTab,
    updateActiveTab: workspace.updateActiveTab,
    isAiOpen: workspace.isAiOpen,
    updateAiOpen: workspace.updateAiOpen,
    setAiViewMode: workspace.setAiViewMode,
    setIsSettingsModalOpen: overlays.setIsSettingsModalOpen,
    activeError: overlays.activeError,
    setActiveError: overlays.setActiveError,
    setJumpToLineTarget: overlays.setJumpToLineTarget,
    setPendingAiPrompt: overlays.setPendingAiPrompt,
    activeSketchDir,
    selectedBoard: hardware.selectedBoard,
    openFiles: fileManager.openFiles,
    setOpenFiles: fileManager.setOpenFiles,
    activeFileName: fileManager.activeFileName,
    setActiveFileName: fileManager.setActiveFileName,
    activeFilePath: fileManager.activeFilePath,
    setActiveFilePath: fileManager.setActiveFilePath,
    setActiveFileId: fileManager.setActiveFileId,
    code: fileManager.code,
    setCode: fileManager.setCode,
    setIsDirty: fileManager.setIsDirty,
    handleSelectFileTab: fileManager.handleSelectFileTab,
    openFileByPath: fileManager.openFileByPath,
    upsertAgentFileTab: fileManager.upsertAgentFileTab,
    syncOpenFilesWithDisk: fileManager.syncOpenFilesWithDisk,
    checkDependencies: diagnostics.checkDependencies,
    schedulePinScan: diagnostics.schedulePinScan,
    scheduleSourceRefresh: sourceControl.scheduleRefresh,
    onCodeInput: lifecycle.onCodeInput,
    addLog: compiler.addLog,
  });

  useGlobalShortcuts({
    onNewFile: fileManager.handleNewFile,
    onNewWindow: () => lifecycle.handleNewWindow(),
    onOpenFile: fileManager.handleOpenFile,
    onSave: fileManager.handleSave,
    onSaveAs: fileManager.handleSaveAs,
    onCloseFile: fileManager.handleCloseFile,
    onCloseSketch: fileManager.handleCloseSketch,
    onCompile: () => compiler.handleCompile(),
    onUpload: () => {
      if (compiler.isUploading()) compiler.cancelUpload();
      else void compiler.handleUpload();
    },
    toggleFullscreen: workspace.toggleFullscreen,
  });

  return {
    overlays,
    activeSketchDir,
    workspace,
    fileManager,
    hardware,
    diagnostics,
    sourceControl,
    compiler,
    lifecycle,
    actions,
  };
}
