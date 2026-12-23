import { createSignal, createEffect, onCleanup } from "solid-js";
import type { BoardInfo } from "../services/hardware";
import { listBoardCores } from "../services/cores";
import { scanMissingLibraries, installLibrary, type MissingLibraryInfo } from "../services/libraries";
import { scanSketchPins, scanSketchCodeFallback, type PinScanReport } from "../services/pinScanner";
import { generateCompileCommands } from "../services/compiler";
import { lspClient, type LspStatus } from "../services/lspClient";
import { buildSketchYaml, constructFullFqbn, extractPlatformId } from "../services/fqbn.ts";
import { saveFileDirect } from "../services/fs";
import { gatherLiveSketchFiles } from "../services/sketchFiles.ts";
import {
  DependencyRetryTracker,
  runLibraryInstallBatch,
  selectInstallCandidates,
  type AutoInstallProgress,
} from "../services/dependencyQueue.ts";
import { getDirName, joinPath } from "../services/pathUtils.ts";
import { isTauri, getErrorMessage } from "../services/utils";
import { logger } from "../services/logger.ts";
import type { OpenFileItem } from "../components/TopBar";

export interface UseSketchDiagnosticsOptions {
  code: () => string;
  openFiles: () => OpenFileItem[];
  activeFileId: () => string;
  activeFilePath: () => string;
  isDirty: () => boolean;
  activeSketchDir: () => string;
  activeTab: () => string | null;
  selectedBoard: () => BoardInfo | null;
  selectedBoardOptions: () => Record<string, string>;
  isCompiling?: () => boolean;
  addLog: (msg: string) => void;
  setIsConsoleOpen: (open: boolean) => void;
  onProfileExported?: () => void;
  onLibraryInstalled?: (installedName: string, requestedName: string) => void;
}

export function useSketchDiagnostics(options: UseSketchDiagnosticsOptions) {
  const [pinScanReport, setPinScanReport] = createSignal<PinScanReport | null>(null);
  const [isScanningPins, setIsScanningPins] = createSignal(false);
  const [missingLibs, setMissingLibs] = createSignal<MissingLibraryInfo[]>([]);
  const [isInstallingLib, setIsInstallingLib] = createSignal(false);
  const [autoInstallProgress, setAutoInstallProgress] = createSignal<AutoInstallProgress | null>(null);
  const autoInstallingLib = () => autoInstallProgress()?.library ?? null;
  const [clangdStatus, setClangdStatus] = createSignal<LspStatus>("idle");

  const retryTracker = new DependencyRetryTracker();
  let isBatchRunning = false;
  let rescanAfterBatch = false;
  let depScanSeq = 0;
  let pinScanTimer: ReturnType<typeof setTimeout> | null = null;
  let pinScanSeq = 0;
  let compileDbTimer: ReturnType<typeof setTimeout> | null = null;
  let lspBootTimer: ReturnType<typeof setTimeout> | null = null;
  let lspBootSettled = false;

  const buildLiveSketchFiles = (overrideCode?: string) => {
    const activeId = options.activeFileId();
    const activeCode = typeof overrideCode === "string" ? overrideCode : options.code();
    return gatherLiveSketchFiles(options.openFiles(), activeId, activeCode);
  };

  const clearPinScanState = () => {
    if (pinScanTimer) {
      clearTimeout(pinScanTimer);
      pinScanTimer = null;
    }
    pinScanSeq += 1;
    setIsScanningPins(false);
    setPinScanReport(null);
  };

  const runPinScan = async (_forceDisk = false, overrideCode?: string) => {
    const currentOpenFiles = options.openFiles();
    if (currentOpenFiles.length === 0) {
      clearPinScanState();
      return;
    }

    const fqbn = options.selectedBoard()?.fqbn || "arduino:avr:uno";
    const dir = options.activeSketchDir();
    const liveFiles = buildLiveSketchFiles(overrideCode);

    if (!isTauri()) {
      setPinScanReport(scanSketchCodeFallback(liveFiles, fqbn));
      return;
    }

    const seq = ++pinScanSeq;
    setIsScanningPins(true);
    try {
      const report = await scanSketchPins(dir, fqbn, liveFiles);
      if (seq === pinScanSeq && options.openFiles().length > 0) {
        setPinScanReport(report);
      }
    } catch (err: unknown) {
      logger.debug("pins", "transient pin scan failed", err);
    } finally {
      if (seq === pinScanSeq) {
        setIsScanningPins(false);
      }
    }
  };

  const schedulePinScan = (delayMs = 150, forceDisk = false, overrideCode?: string) => {
    if (options.openFiles().length === 0) {
      clearPinScanState();
      return;
    }
    if (pinScanTimer) clearTimeout(pinScanTimer);
    pinScanTimer = setTimeout(() => {
      pinScanTimer = null;
      void runPinScan(forceDisk, overrideCode);
    }, delayMs);
  };

  createEffect(() => {
    const files = options.openFiles();
    const liveCode = options.code();
    const tab = options.activeTab();
    // Track reactive dependencies so switching tabs, boards, or directories triggers a scan
    options.activeFileId();
    options.selectedBoard()?.fqbn;
    options.activeSketchDir();

    if (files.length === 0) {
      clearPinScanState();
      setMissingLibs([]);
      return;
    }

    schedulePinScan(tab === "pinout" ? 80 : 200, false, liveCode);
  });

  const runMissingLibScan = async (sourceCode: string, fileList?: OpenFileItem[]) => {
    const filesToUse = fileList || options.openFiles();
    const activeId = options.activeFileId();
    const activeName = filesToUse.find((f) => f.id === activeId)?.name;
    const liveFiles = gatherLiveSketchFiles(filesToUse, activeId, sourceCode);
    const localFileNames = filesToUse.map((f) => f.name);
    const extraCodes = liveFiles
      .filter((f) => f.name !== activeName)
      .map((f) => f.content)
      .filter((c) => c.trim().length > 0);
    const sketchDir =
      options.activeSketchDir() ||
      (() => {
        const firstPath = filesToUse.find((f) => f.path)?.path || "";
        return firstPath ? getDirName(firstPath) : "";
      })();

    return scanMissingLibraries(sourceCode, localFileNames, undefined, extraCodes, sketchDir);
  };

  const checkDependencies = async (sourceCode: string, fileList?: OpenFileItem[]) => {
    const seq = ++depScanSeq;
    try {
      const filesToUse = fileList || options.openFiles();
      const sketchKey =
        options.activeSketchDir() ||
        filesToUse.find((f) => f.path)?.path ||
        filesToUse[0]?.id ||
        "";
      retryTracker.resetIfSketchChanged(sketchKey);

      const missing = await runMissingLibScan(sourceCode, filesToUse);
      if (seq !== depScanSeq) return;
      setMissingLibs(missing);

      if (isBatchRunning) {
        rescanAfterBatch = true;
        return;
      }

      const candidates = selectInstallCandidates(missing, true).filter((item) =>
        retryTracker.canAttemptAutoInstall(item.suggested_library)
      );
      if (candidates.length === 0) return;

      isBatchRunning = true;
      let installedCount = 0;
      try {
        installedCount = await runLibraryInstallBatch(candidates, retryTracker, {
          install: (name) => installLibrary(name),
          onProgress: (prog) => setAutoInstallProgress(prog),
          onItemStart: (item, idx, total) => {
            const prefix = total > 1 ? `[Auto-Install ${idx}/${total}]` : "[Auto-Install]";
            options.addLog(
              `\n${prefix} Detected #include <${item.header}>. Installing "${item.suggested_library}" via toolchain...`
            );
          },
          onItemSuccess: (installedName, requestedName) => {
            options.addLog(`[Auto-Install] Successfully installed "${installedName}"!`);
            options.onLibraryInstalled?.(installedName, requestedName);
          },
          onItemError: (item, errMsg) => {
            options.addLog(
              `[Auto-Install] Could not auto-install "${item.suggested_library}": ${errMsg}`
            );
          },
        });
      } finally {
        isBatchRunning = false;
      }

      if (installedCount > 0 || rescanAfterBatch) {
        rescanAfterBatch = false;
        const updated = await runMissingLibScan(options.code(), options.openFiles());
        setMissingLibs(updated);
        if (installedCount > 0) {
          void refreshProfileAndLsp(options.activeFilePath(), options.selectedBoard());
        }
      }
    } catch (err: unknown) {
      logger.warn("libraries", "dependency scan failed", err);
    }
  };

  const handleInstallLibrary = async (libName: string) => {
    if (isBatchRunning) return;
    isBatchRunning = true;
    setIsInstallingLib(true);
    options.addLog(`\n[Library Manager] Installing "${libName}"...`);
    try {
      const res = await installLibrary(libName);
      if (res.success) {
        const installedName = res.target || libName;
        retryTracker.clearSuccess(libName);
        retryTracker.clearSuccess(installedName);
        options.addLog(`[Library Manager] Successfully installed "${installedName}"!`);
        options.onLibraryInstalled?.(installedName, libName);
        const updated = await runMissingLibScan(options.code(), options.openFiles());
        setMissingLibs(updated);
        void refreshProfileAndLsp(options.activeFilePath(), options.selectedBoard());
      } else {
        options.addLog(
          `[Library Manager Error] Could not install "${libName}": ${res.stderr || "Installation failed"}`
        );
      }
    } catch (err: unknown) {
      options.addLog(`[Library Manager Error] ${getErrorMessage(err)}`);
    } finally {
      isBatchRunning = false;
      setIsInstallingLib(false);
    }
  };

  const handleInstallAllMissing = async () => {
    if (isBatchRunning) return;
    const candidates = selectInstallCandidates(missingLibs(), false);
    if (candidates.length === 0) return;

    isBatchRunning = true;
    setIsInstallingLib(true);
    let installedCount = 0;
    try {
      installedCount = await runLibraryInstallBatch(candidates, retryTracker, {
        install: (name) => installLibrary(name),
        onProgress: (prog) => setAutoInstallProgress(prog),
        onItemStart: (item, idx, total) => {
          options.addLog(
            `\n[Library Manager ${idx}/${total}] Installing "${item.suggested_library}"...`
          );
        },
        onItemSuccess: (installedName, requestedName) => {
          options.addLog(`[Library Manager] Successfully installed "${installedName}"!`);
          options.onLibraryInstalled?.(installedName, requestedName);
        },
        onItemError: (item, errMsg) => {
          options.addLog(
            `[Library Manager Error] Could not install "${item.suggested_library}": ${errMsg}`
          );
        },
      });
      const updated = await runMissingLibScan(options.code(), options.openFiles());
      setMissingLibs(updated);
      if (installedCount > 0) {
        void refreshProfileAndLsp(options.activeFilePath(), options.selectedBoard());
      }
    } finally {
      isBatchRunning = false;
      setIsInstallingLib(false);
    }
  };

  const refreshProfileAndLsp = async (filePath?: string, board?: BoardInfo | null) => {
    const dir = filePath ? getDirName(filePath) : "";
    if (!dir) return;

    if (isTauri()) {
      const status = await lspClient.start(dir);
      setClangdStatus(status);
    }

    if (board && isTauri()) {
      const fullFqbn = constructFullFqbn(board.fqbn, options.selectedBoardOptions());
      const scheduleCompileDb = (delayMs: number) => {
        if (compileDbTimer) clearTimeout(compileDbTimer);
        compileDbTimer = setTimeout(() => {
          compileDbTimer = null;
          if (options.isCompiling?.()) {
            scheduleCompileDb(2000);
            return;
          }
          void generateCompileCommands(dir, fullFqbn).then((compileCommandsDir) => {
            if (compileCommandsDir) {
              void lspClient.start(dir, compileCommandsDir).then((st) => setClangdStatus(st));
            }
          });
        }, delayMs);
      };
      scheduleCompileDb(3000);
    }
  };

  createEffect(() => {
    const fp = options.activeFilePath();
    const board = options.selectedBoard();
    if (!fp) return;
    if (!lspBootSettled) {
      if (lspBootTimer) clearTimeout(lspBootTimer);
      lspBootTimer = setTimeout(() => {
        lspBootTimer = null;
        lspBootSettled = true;
        void refreshProfileAndLsp(fp, board);
      }, 800);
      return;
    }
    void refreshProfileAndLsp(fp, board);
  });

  const handleExportSketchProfile = async () => {
    const dir = options.activeSketchDir();
    const board = options.selectedBoard();
    if (!dir) {
      options.setIsConsoleOpen(true);
      options.addLog("[Profile] Save your sketch to disk before exporting sketch.yaml.");
      return;
    }
    if (!board) {
      options.setIsConsoleOpen(true);
      options.addLog("[Profile] Select a target board before exporting sketch.yaml.");
      return;
    }

    const fullFqbn = constructFullFqbn(board.fqbn, options.selectedBoardOptions());
    const platformId = extractPlatformId(fullFqbn);
    let platformVersion: string | null = null;
    try {
      const cores = await listBoardCores();
      const matched = cores.find((c) => c.id === platformId && c.isInstalled);
      platformVersion = matched?.installedVersion || null;
    } catch {
      // Non-fatal fallback
    }

    const yaml = buildSketchYaml({ fqbn: fullFqbn, platformVersion });
    const yamlPath = joinPath(dir, "sketch.yaml");
    const saveRes = await saveFileDirect(yamlPath, yaml);
    options.setIsConsoleOpen(true);
    if (!saveRes.success) {
      options.addLog(
        `[Profile Error] Failed to write ${yamlPath}: ${saveRes.error || "Unknown error"}`
      );
      return;
    }
    options.onProfileExported?.();
    options.addLog(`[Profile] Saved reproducible build profile: ${yamlPath} (${fullFqbn})`);
  };

  onCleanup(() => {
    if (pinScanTimer) clearTimeout(pinScanTimer);
    if (compileDbTimer) clearTimeout(compileDbTimer);
    if (lspBootTimer) clearTimeout(lspBootTimer);
    void lspClient.stop();
  });

  return {
    pinScanReport,
    isScanningPins,
    schedulePinScan,
    runPinScan,
    missingLibs,
    setMissingLibs,
    isInstallingLib,
    autoInstallingLib,
    autoInstallProgress,
    checkDependencies,
    handleInstallLibrary,
    handleInstallAllMissing,
    clangdStatus,
    refreshProfileAndLsp,
    handleExportSketchProfile,
  };
}
