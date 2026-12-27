import { Component, Show, Suspense, createSignal, lazy, onCleanup, onMount } from "solid-js";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { StatusBar } from "./components/StatusBar";
import { Console } from "./components/Console";
import { EditorBanners } from "./components/app/EditorBanners";
import { WorkspaceDrawers } from "./components/app/WorkspaceDrawers";
import { WorkspaceEditorPane } from "./components/app/WorkspaceEditorPane";
import { AppModals } from "./components/app/AppModals";
import { updateState } from "./services/update/core";
import { gitFileDiff } from "./services/git";
import { DrawerSkeleton } from "./components/ui/Skeletons";
import { gatherLiveSketchFiles } from "./services/sketchFiles.ts";
import { getBaseName } from "./services/pathUtils.ts";
import { SETTINGS_KEYS, setNumberSetting, setStringSetting } from "./services/settingsStore";
import type { BoardInfo } from "./services/hardware";
import { countActionableDownloads, listDownloads } from "./services/downloads.ts";
import { listenEvent } from "./services/ipc.ts";
import { isTauri } from "./services/utils.ts";
import { useAppShell } from "./hooks/useAppShell";
import {
  MIN_AI_DRAWER_WIDTH,
  getMaxAiDrawerWidth,
  getDefaultAiDrawerWidth,
} from "./hooks/useWorkspaceLifecycle";

const AICopilotDrawer = lazy(() =>
  import("./components/AICopilotDrawer").then((m) => ({ default: m.AICopilotDrawer }))
);

const App: Component = () => {
  let getEditorValue: (() => string) | null = null;
  const {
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
  } = useAppShell(() => (getEditorValue ? getEditorValue() : null));

  const [examplesFocusSeq, setExamplesFocusSeq] = createSignal(0);
  const [downloadCount, setDownloadCount] = createSignal(0);
  const openExamplesInFiles = () => {
    setExamplesFocusSeq((n) => n + 1);
    workspace.updateActiveTab("files");
  };

  onMount(() => {
    if (!isTauri()) return;
    let disposed = false;
    const syncCount = () => {
      void listDownloads()
        .then((snap) => {
          if (!disposed) setDownloadCount(countActionableDownloads(snap.items));
        })
        .catch(() => {});
    };
    syncCount();
    let unlisten: (() => void) | null = null;
    void listenEvent("downloads-updated", syncCount).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
  });

  const handleSelectBoard = (board: BoardInfo) => {
    hardware.selectBoard(board);
  };

  return (
    <div class="flex h-dvh w-full bg-bg-canvas text-text-primary overflow-hidden font-sans">
      <Sidebar
        activeTab={workspace.activeTab()}
        isAiOpen={workspace.isAiOpen()}
        onTabChange={actions.handleTabChange}
        onOpenSettings={() => overlays.setIsSettingsModalOpen(true)}
        gitChangedCount={sourceControl.changedCount()}
        pinoutIssueCount={(diagnostics.pinScanReport()?.conflictCount ?? 0) + (diagnostics.pinScanReport()?.warningCount ?? 0)}
        downloadCount={downloadCount()}
      />

      <div class="flex-1 flex flex-col h-full overflow-hidden min-w-0">
        <TopBar
          selectedBoard={hardware.selectedBoard()}
          recentBoards={hardware.recentBoards()}
          selectedPort={hardware.selectedPort()}
          isPortTakenOver={compiler.isPortTakenOver()}
          boardOptions={hardware.boardConfigOptions()}
          selectedBoardOptions={hardware.selectedBoardOptions()}
          onBoardOptionsChange={hardware.handleBoardOptionsChange}
          onResetBoardOptionsDefaults={hardware.handleResetBoardOptionsDefaults}
          isLoadingBoardOptions={hardware.isLoadingBoardOptions()}
          activeFileId={fileManager.activeFileId()}
          activeFileName={fileManager.activeFileName()}
          activeFilePath={fileManager.activeFilePath()}
          isDirty={fileManager.isDirty()}
          openFiles={fileManager.openFiles()}
          isCompiling={compiler.isCompiling()}
          isUploading={compiler.isUploading()}
          isCancellingUpload={compiler.isCancellingUpload()}
          isConsoleOpen={compiler.isConsoleOpen()}
          isAiOpen={workspace.isAiOpen()}
          isFullscreen={workspace.isFullscreen()}
          updatePhase={updateState().phase}
          updateVersion={updateState().info?.version}
          updateProgress={updateState().progress}
          onOpenUpdateModal={() => overlays.setIsUpdateModalOpen(true)}
          onToggleFullscreen={workspace.toggleFullscreen}
          onSelectBoard={handleSelectBoard}
          onOpenBoardsManager={() => workspace.updateActiveTab("boards")}
          onSelectPortClick={() => { hardware.refreshPorts(false); overlays.setIsPortModalOpen(true); }}
          onCompile={compiler.handleCompile}
          onUpload={() => {
            if (compiler.isUploading()) compiler.cancelUpload();
            else void compiler.handleUpload();
          }}
          onToggleConsole={() => compiler.setIsConsoleOpen((prev) => !prev)}
          onToggleAi={() => {
            const nextOpen = !workspace.isAiOpen();
            if (nextOpen) workspace.setAiViewMode("chat");
            workspace.updateAiOpen(nextOpen);
          }}
          onNewFile={fileManager.handleNewFile}
          onNewWindow={lifecycle.handleNewWindow}
          onOpenFile={fileManager.handleOpenFile}
          onOpenExamples={openExamplesInFiles}
          onCloseFile={fileManager.handleCloseFile}
          onCloseSketch={fileManager.handleCloseSketch}
          onCloseAll={fileManager.handleCloseAllFiles}
          onSave={fileManager.handleSave}
          onSaveAs={fileManager.handleSaveAs}
          onExportSketchProfile={() => void diagnostics.handleExportSketchProfile()}
          canExportSketchProfile={Boolean(activeSketchDir() && hardware.selectedBoard())}
          onSelectTab={fileManager.handleSelectFileTab}
          onCloseTab={fileManager.handleCloseFileTab}
        />

        <div class="flex-1 flex overflow-hidden relative min-h-0">
          <WorkspaceDrawers
            activeTab={workspace.activeTab()}
            filesEverOpened={lifecycle.filesEverOpened()}
            gitEverOpened={lifecycle.gitEverOpened()}
            downloadsEverOpened={lifecycle.downloadsEverOpened()}
            onDownloadCountChange={setDownloadCount}
            examplesFocusSeq={examplesFocusSeq()}
            onCloseTab={() => workspace.updateActiveTab(null)}
            openFiles={fileManager.openFiles()}
            activeFileId={fileManager.activeFileId()}
            activeFilePath={fileManager.activeFilePath()}
            activeFileName={fileManager.activeFileName()}
            recentFiles={fileManager.recentFiles()}
            onSelectFile={fileManager.handleSelectFileTab}
            onOpenFileByPath={(fp, fn) => void fileManager.openFileByPath(fp, fn)}
            onCloseFile={fileManager.handleCloseFileTab}
            onNewFile={fileManager.handleNewFile}
            onOpenFile={fileManager.handleOpenFile}
            onClearRecents={fileManager.handleClearRecents}
            onRemoveRecent={fileManager.handleRemoveRecent}
            onOpenSketchFromSketchbook={fileManager.handleOpenSketchFromSketchbook}
            onAddNewTabToSketch={fileManager.handleAddNewTabToSketch}
            sketchDir={activeSketchDir()}
            isVirtualSketch={sourceControl.isVirtual()}
            repoInfo={sourceControl.repoInfo()}
            gitStatus={sourceControl.status()}
            gitBranches={sourceControl.branches()}
            gitGraphCommits={sourceControl.graphCommits()}
            gitIsLoading={sourceControl.isLoading()}
            gitStatusError={sourceControl.error()}
            onRefreshGit={() => sourceControl.refresh({ includeDetails: true })}
            onAfterGitMutate={(mutatedPath) => { void fileManager.syncOpenFilesWithDisk(mutatedPath ? [mutatedPath] : undefined); }}
            onOpenGitDiff={(filePath, staged) => {
              void (async () => {
                const dir = activeSketchDir();
                const diff = await gitFileDiff(dir, filePath, staged);
                if (diff) overlays.setActiveGitDiff({ diff, requestPath: filePath, sketchDir: dir });
              })();
            }}
            selectedBoard={hardware.selectedBoard()}
            boards={hardware.boards()}
            onSelectBoard={handleSelectBoard}
            onBoardsUpdated={hardware.setBoards}
            pinScanReport={diagnostics.pinScanReport()}
            isScanningPins={diagnostics.isScanningPins()}
            onRefreshPinScan={() => void diagnostics.runPinScan(true)}
            onJumpToPin={actions.handleJumpToPin}
            librarySearchSeed={overlays.librarySearchSeed()}
            onLibraryChanged={() => {
              if (overlays.activeError()?.action_kind === "install_library") overlays.setActiveError(null);
              void diagnostics.checkDependencies(fileManager.code());
            }}
            onCloseLibraries={() => {
              workspace.updateActiveTab(null);
              overlays.setLibrarySearchSeed(undefined);
              void diagnostics.checkDependencies(fileManager.code());
            }}
            onLog={compiler.addLog}
          />

          <div class="flex-1 flex flex-col h-full overflow-hidden min-w-0">
            <main class="flex-1 flex flex-col h-full overflow-hidden bg-bg-canvas">
              <EditorBanners
                hasOpenFiles={fileManager.openFiles().length > 0}
                activeFileName={fileManager.activeFileName()}
                autoInstallingLib={diagnostics.autoInstallingLib()}
                autoInstallProgress={diagnostics.autoInstallProgress()}
                boardMismatch={hardware.boardMismatch()}
                missingLibs={diagnostics.missingLibs()}
                isInstallingLib={diagnostics.isInstallingLib()}
                activeError={overlays.activeError()}
                getLogsText={compiler.getLogsText}
                onSwitchBoardByHint={hardware.handleSwitchBoardByHint}
                onDismissMismatch={hardware.setDismissedMismatchKey}
                onManageLibrary={(lib) => { overlays.setLibrarySearchSeed(lib); workspace.updateActiveTab("libraries"); }}
                onInstallLibrary={(lib) => void diagnostics.handleInstallLibrary(lib)}
                onInstallAllMissing={() => void diagnostics.handleInstallAllMissing()}
                onClearMissingLibs={() => diagnostics.setMissingLibs([])}
                onClearActiveError={() => overlays.setActiveError(null)}
                onJumpToFileLine={actions.handleJumpToPin}
                onExplainWithFlashAgent={(raw) => void actions.handleExplainWithFlashAgent(raw)}
                onInstallCore={(target) => void hardware.handleInstallCore(target)}
                onApplyFix={actions.handleApplyFix}
              />

              <WorkspaceEditorPane
                openFiles={fileManager.openFiles()}
                activeFileId={fileManager.activeFileId()}
                activeFileName={fileManager.activeFileName()}
                activeFilePath={fileManager.activeFilePath()}
                code={fileManager.code()}
                sketchDir={activeSketchDir()}
                isGitRepo={sourceControl.repoInfo()?.isRepo === true}
                repoRoot={sourceControl.repoInfo()?.repoRoot}
                gitRevision={sourceControl.revision()}
                jumpToLine={overlays.jumpToLineTarget()}
                activeGitDiff={overlays.activeGitDiff()}
                recentFiles={fileManager.recentFiles()}
                onClearGitDiff={() => overlays.setActiveGitDiff(null)}
                onSelectTab={fileManager.handleSelectFileTab}
                onCloseTab={fileManager.handleCloseFileTab}
                onCloseSketch={fileManager.handleCloseSketch}
                onCloseOtherTabs={fileManager.handleCloseOtherTabs}
                onNewFile={fileManager.handleNewFile}
                onOpenFile={fileManager.handleOpenFile}
                onOpenSketchbook={() => workspace.updateActiveTab("files")}
                onOpenExamples={openExamplesInFiles}
                onOpenRecent={(p) => fileManager.openFileByPath(p, getBaseName(p) || "sketch.ino")}
                onOpenAI={() => { workspace.setAiViewMode("chat"); workspace.updateAiOpen(true); }}
                onOpenFileByPath={(fp, fn) => void fileManager.openFileByPath(fp, fn)}
                onCodeChange={lifecycle.onCodeInput}
                onSave={() => { void fileManager.handleSave(); diagnostics.schedulePinScan(150, true); }}
                onEditorReady={(fn) => { getEditorValue = fn; }}
              />
            </main>

            <Console
              logBuffer={compiler.logBuffer}
              logVersion={compiler.logVersion()}
              getLogsSnapshot={compiler.getLogsSnapshot}
              isCompiling={compiler.isCompiling()}
              rawSerialBytes={compiler.rawSerialBytes()}
              memoryReport={compiler.memoryReport()}
              plotterFrames={compiler.plotterFrames()}
              isOpen={compiler.isConsoleOpen()}
              isUploading={compiler.isUploading()}
              lastUploadFailed={compiler.lastUploadFailed()}
              onRetryUpload={() => compiler.handleUpload()}
              onRetrySafeUpload={() => compiler.handleUpload(undefined, 115200)}
              onClose={() => compiler.setIsConsoleOpen(false)}
              onClear={compiler.handleClearLogs}
              onClearPlotter={compiler.handleClearPlotter}
              selectedBoardFqbn={hardware.selectedBoard()?.fqbn}
              onOpenFileAtLine={(fp, _line) => { void fileManager.openFileByPath(fp, getBaseName(fp) || "sketch.ino"); }}
              selectedPort={hardware.selectedPort()}
              baudRate={compiler.baudRate()}
              onBaudRateChange={compiler.setBaudRate}
              lineEnding={compiler.lineEnding()}
              onLineEndingChange={compiler.setLineEnding}
              autoScroll={compiler.autoScroll()}
              onToggleAutoScroll={compiler.toggleAutoScroll}
              showTimestamp={compiler.showTimestamp()}
              onToggleTimestamp={compiler.toggleTimestamp}
              onSendSerial={compiler.handleSendSerial}
              onResetBoard={compiler.handleResetBoard}
              detectedBaud={compiler.detectedSketchBaud()}
            />
          </div>

          <Show when={lifecycle.aiEverOpened()}>
            <Suspense fallback={<Show when={workspace.isAiOpen()}><DrawerSkeleton side="right" widthClass="w-80" label="Loading Flash Agent" /></Show>}>
              <AICopilotDrawer
                isOpen={workspace.isAiOpen()}
                viewMode={workspace.aiViewMode()}
                onViewModeChange={(m) => workspace.setAiViewMode(m)}
                width={workspace.aiDrawerWidth()}
                onWidthChange={(newWidth) => {
                  const clamped = Math.round(Math.max(MIN_AI_DRAWER_WIDTH, Math.min(getMaxAiDrawerWidth(), newWidth)));
                  workspace.setAiDrawerWidth(clamped);
                  setNumberSetting(SETTINGS_KEYS.AI_PANEL_WIDTH, clamped);
                }}
                onResetWidth={() => {
                  const defaultW = getDefaultAiDrawerWidth();
                  workspace.setAiDrawerWidth(defaultW);
                  setNumberSetting(SETTINGS_KEYS.AI_PANEL_WIDTH, defaultW);
                }}
                onClose={() => workspace.updateAiOpen(false)}
                onInsertCode={actions.handleInsertCode}
                onApplyCode={actions.handleApplyCode}
                onApplyFileEdit={actions.handleApplyAgentFileEdit}
                onEnsureSketchDir={() => fileManager.ensureSketchFolder()}
                sketchFiles={gatherLiveSketchFiles(fileManager.openFiles(), fileManager.activeFileId(), fileManager.code())}
                pendingExternalPrompt={overlays.pendingAiPrompt()}
                onConsumeExternalPrompt={(nonce) => { if (overlays.pendingAiPrompt()?.nonce === nonce) overlays.setPendingAiPrompt(null); }}
                onCompile={compiler.handleCompile}
                onSwitchBoard={hardware.handleSwitchBoardByHint}
                onUpload={compiler.handleUpload}
                currentCode={fileManager.code()}
                activeFileName={fileManager.activeFileName() || "sketch.ino"}
                sketchDir={activeSketchDir()}
                selectedBoard={hardware.selectedBoard()}
                selectedPort={hardware.selectedPort()}
                isCompiling={compiler.isCompiling()}
                isUploading={compiler.isUploading()}
                onCheckpointRestored={() => {
                  void fileManager.syncOpenFilesWithDisk();
                  void sourceControl.refresh({ includeDetails: workspace.activeTab() === "git", silent: true });
                }}
                onReviewCodeDiff={(req) => overlays.setPendingAgentDiff(req)}
              />
            </Suspense>
          </Show>
        </div>

        <StatusBar
          selectedBoard={hardware.selectedBoard()}
          isCompiling={compiler.isCompiling()}
          isUploading={compiler.isUploading()}
          isCancellingUpload={compiler.isCancellingUpload()}
          lastElapsedMs={compiler.lastElapsedMs()}
          lastBuildSuccess={compiler.lastBuildSuccess()}
          ccacheUsed={compiler.ccacheUsed()}
          lastAction={compiler.lastAction()}
          compileStatusText={compiler.compileStatusText()}
          backgroundStatusText={compiler.backgroundStatusText()}
          clangdStatus={diagnostics.clangdStatus()}
        />
      </div>

      <AppModals
        portModalEverOpened={lifecycle.portModalEverOpened()}
        isPortModalOpen={overlays.isPortModalOpen()}
        ports={hardware.ports()}
        selectedPort={hardware.selectedPort()}
        uploadSpeed={compiler.uploadSpeed()}
        onSelectSpeed={(speed) => {
          compiler.setUploadSpeed(speed);
          setStringSetting(SETTINGS_KEYS.UPLOAD_SPEED, String(speed));
          compiler.addLog(
            speed === "auto"
              ? `[Uploader] Upload baud rate configured to: Auto (921600 for ESP32 with auto-fallback)`
              : `[Uploader] Upload baud rate configured to: ${speed}`
          );
        }}
        onSelectPort={(p) => hardware.selectPort(p)}
        onRefreshPorts={() => hardware.refreshPorts(false)}
        onClosePortModal={() => overlays.setIsPortModalOpen(false)}
        updateModalEverOpened={lifecycle.updateModalEverOpened()}
        isUpdateModalOpen={overlays.isUpdateModalOpen()}
        onCloseUpdateModal={() => overlays.setIsUpdateModalOpen(false)}
        onOpenUpdateModal={() => overlays.setIsUpdateModalOpen(true)}
        settingsModalEverOpened={lifecycle.settingsModalEverOpened()}
        isSettingsModalOpen={overlays.isSettingsModalOpen()}
        onCloseSettingsModal={() => overlays.setIsSettingsModalOpen(false)}
        isCompiling={compiler.isCompiling()}
        isUploading={compiler.isUploading()}
        hasUnsavedChanges={fileManager.openFiles().some((f) => f.isDirty) || fileManager.isDirty()}
        pendingAgentDiff={overlays.pendingAgentDiff()}
        onClearPendingAgentDiff={() => overlays.setPendingAgentDiff(null)}
        otaPasswordPrompt={overlays.otaPasswordPrompt()}
        onCloseOtaPasswordPrompt={() => overlays.setOtaPasswordPrompt(null)}
      />
    </div>
  );
};

export default App;
