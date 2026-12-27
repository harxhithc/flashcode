import { createSignal, onMount } from "solid-js";
import type { BoardInfo, SerialPortInfo } from "../services/hardware";
import {
  UPLOAD_STOPPED_PREFIX,
  compileSketch,
  isCancellationMessage,
  isUploadStoppedMessage,
  uploadSketch,
} from "../services/compiler";
import type { ErrorTranslationResponse } from "../types/api.ts";
import { constructFullFqbn } from "../services/fqbn.ts";
import { gatherLiveSketchFiles } from "../services/sketchFiles.ts";
import { stopSerialMonitor } from "../services/hardware";
import { isTauri, getErrorMessage } from "../services/utils";
import { logger } from "../services/logger.ts";
import { OpenFileItem } from "../components/TopBar";
import { getDirName } from "../services/pathUtils.ts";
import { isUploadOwnerClosed, type UploadOwnerTarget } from "../services/ui/fileTabs.ts";
import {
  SETTINGS_KEYS,
  getBooleanSetting,
  getStringSetting,
  setBooleanSetting,
} from "../services/settingsStore";
import { extractOtaIp, getHasOtaPassword, isOtaPort } from "../services/ota";
import { useSerialMonitor } from "./useSerialMonitor";
import { useToolchainEvents } from "./useToolchainEvents";

export interface CompilerPipelineOptions {
  getLiveCode: () => string;
  openFiles: () => OpenFileItem[];
  activeFileId: () => string;
  selectedBoard: () => BoardInfo | null;
  selectedPort: () => SerialPortInfo | null;
  boardOptions?: () => Record<string, string>;
  setIsPortModalOpen: (open: boolean) => void;
  setActiveError: (err: ErrorTranslationResponse | null) => void;
  onRequestOtaPassword?: (port: SerialPortInfo) => Promise<string | null>;
  onMissingHeaderDetected?: () => void;
  getActiveLibraryDownload?: () => string | null;
}

export function useCompilerPipeline(options: CompilerPipelineOptions) {
  const [isCompiling, setIsCompiling] = createSignal(false);
  const [isUploading, setIsUploading] = createSignal(false);
  const [isCancellingUpload, setIsCancellingUpload] = createSignal(false);
  const [uploadSpeed, setUploadSpeed] = createSignal<string | number>("auto");
  const [lastUploadFailed, setLastUploadFailed] = createSignal<boolean>(false);
  const [isConsoleOpen, setIsConsoleOpen] = createSignal(true);
  const [lastElapsedMs, setLastElapsedMs] = createSignal<number | null>(null);
  const [lastBuildSuccess, setLastBuildSuccess] = createSignal<boolean | null>(null);
  const [ccacheUsed, setCcacheUsed] = createSignal(false);
  const [lastAction, setLastAction] = createSignal<"compile" | "upload" | null>(null);

  let compileAbortController: AbortController | null = null;
  let uploadAbortController: AbortController | null = null;
  let activeUploadOwner: UploadOwnerTarget | null = null;
  let didStreamUploadLogs = false;

  const serial = useSerialMonitor({
    getLiveCode: options.getLiveCode,
    selectedPort: options.selectedPort,
    isConsoleOpen,
    isUploading,
  });

  const toolchain = useToolchainEvents({
    isCompiling,
    addLog: serial.addLog,
    enqueueLogs: serial.enqueueLogs,
    onUploadStreamLog: () => {
      didStreamUploadLogs = true;
    },
  });

  onMount(() => {
    const savedSpeed = getStringSetting(SETTINGS_KEYS.UPLOAD_SPEED, "");
    if (savedSpeed) setUploadSpeed(savedSpeed);
    setIsConsoleOpen(getBooleanSetting(SETTINGS_KEYS.CONSOLE_OPEN, true));
  });

  const setConsoleOpenAndPersist = (val: boolean | ((prev: boolean) => boolean)) => {
    setIsConsoleOpen((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      setBooleanSetting(SETTINGS_KEYS.CONSOLE_OPEN, next);
      return next;
    });
  };

  const handleExplainError = async (errorTrace: string) => {
    const board = options.selectedBoard()?.fqbn || options.selectedBoard()?.name || "arduino:avr:uno";
    const { aiTranslateError } = await import("../services/ai");
    const translation = await aiTranslateError(errorTrace, options.getLiveCode(), board);
    options.setActiveError(translation);
    if (translation?.action_kind === "install_library") {
      options.onMissingHeaderDetected?.();
    }
  };

  const gatherSketchFiles = (liveCode: string) =>
    gatherLiveSketchFiles(options.openFiles(), options.activeFileId(), liveCode);

  const handleCompile = async (
    overrideCode?: string,
    compileOpts?: { suppressErrorCard?: boolean; boardOverride?: BoardInfo; signal?: AbortSignal | undefined }
  ): Promise<{ success: boolean; elapsed_ms: number; stdout: string; stderr: string; error?: string }> => {
    if (compileOpts?.signal?.aborted) {
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "Compilation cancelled.", error: "Cancelled" };
    }

    if (isCompiling()) {
      serial.addLog("[Compiler] Compilation already in progress, please wait...");
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "Compilation already running." };
    }

    if (options.openFiles().length === 0) {
      serial.addLog("[Compile Warning] No sketch open. Please create (Ctrl+N) or open a sketch first.");
      setIsConsoleOpen(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "No sketch open." };
    }

    const board = compileOpts?.boardOverride ?? options.selectedBoard();
    if (!board) {
      serial.addLog("[Error] Please select a target board first.");
      setIsConsoleOpen(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "No target board selected." };
    }

    const targetCode = typeof overrideCode === "string" ? overrideCode : options.getLiveCode();
    const effectiveOptions = compileOpts?.boardOverride ? {} : options.boardOptions?.() || {};
    const effectiveFqbn = constructFullFqbn(board.fqbn, effectiveOptions);
    toolchain.setCompileStatusText(`Compiling sketch (${board.architecture || "target"})...`);
    setIsCompiling(true);
    setIsConsoleOpen(true);
    serial.addLog(`\n[Compiler] Verifying code for ${board.name} (${effectiveFqbn})...`);

    if (compileAbortController) {
      compileAbortController.abort();
    }
    const localController = new AbortController();
    compileAbortController = localController;
    const currentSignal = localController.signal;
    const externalSignal = compileOpts?.signal;
    const onExternalAbort = () => localController.abort();
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    didStreamUploadLogs = false;

    try {
      const currentFiles = gatherSketchFiles(targetCode);
      const activePath = options.openFiles().find((f) => f.id === options.activeFileId())?.path;

      const result = await compileSketch(
        targetCode,
        effectiveFqbn,
        "verify",
        currentFiles,
        currentSignal,
        activePath
      );
      setLastElapsedMs(result.elapsed_ms);
      setCcacheUsed(result.ccache_used);

      if (!didStreamUploadLogs) {
        if (result.stdout) {
          serial.addLogs(result.stdout.split("\n").filter(Boolean));
        }
        if (result.stderr) {
          serial.addLogs(result.stderr.split("\n").filter(Boolean));
        }
      }

      if (result.success) {
        setLastAction("compile");
        setLastBuildSuccess(true);
        setLastElapsedMs(result.elapsed_ms);
        setCcacheUsed(Boolean(result.ccache_used));
        const cacheTag = result.cached_build
          ? "(cached binary)"
          : result.ccache_used
          ? "(ccache active)"
          : "";
        serial.addLog(
          `[Success] Verification succeeded in ${result.elapsed_ms}ms! ${cacheTag}`
        );
        options.setActiveError(null);
      } else {
        setLastAction("compile");
        setLastBuildSuccess(false);
        setLastElapsedMs(result.elapsed_ms);
        serial.addLog(`[Verify Failed] Real compiler error returned by GCC/Clang (${result.elapsed_ms}ms).`);
        if (!compileOpts?.suppressErrorCard) {
          handleExplainError(result.stderr || result.stdout);
        }
      }
      return result;
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === "AbortError") {
        serial.addLog("[Compiler] Compilation cancelled.");
        return { success: false, elapsed_ms: 0, stdout: "", stderr: "Compilation cancelled.", error: "Cancelled" };
      }
      const errMsg = getErrorMessage(e);
      if (currentSignal.aborted || isCancellationMessage(errMsg)) {
        serial.addLog("[Compiler] Compilation cancelled.");
        return { success: false, elapsed_ms: 0, stdout: "", stderr: "Compilation cancelled.", error: "Cancelled" };
      }
      serial.addLog(`[Compilation Failed] ${errMsg}`);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: errMsg, error: errMsg };
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (compileAbortController === localController) {
        compileAbortController = null;
      }
      toolchain.setCompileStatusText(null);
      setIsCompiling(false);
    }
  };

  const cancelUpload = (reason?: string) => {
    if (!isUploading() || !uploadAbortController || uploadAbortController.signal.aborted) {
      return;
    }
    setIsCancellingUpload(true);
    serial.addLog(reason ? `[Upload] ${reason}` : "[Upload] Stopping upload...");
    uploadAbortController.abort();
  };

  const cancelUploadIfOwnerClosed = (
    remainingTabs: readonly OpenFileItem[],
    caseInsensitive = false
  ) => {
    if (isUploadOwnerClosed(activeUploadOwner, remainingTabs, caseInsensitive)) {
      cancelUpload("Sketch closed — stopping upload...");
    }
  };

  const handleUpload = async (
    overrideCode?: string,
    forcedSpeed?: number | string,
    signal?: AbortSignal | undefined
  ): Promise<{ success: boolean; elapsed_ms: number; stdout: string; stderr: string; error?: string }> => {
    if (signal?.aborted) {
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "Upload cancelled.", error: "Cancelled" };
    }

    if (isCompiling()) {
      serial.addLog("[Upload] A compilation is currently running, please wait...");
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "Compilation already running." };
    }

    if (isUploading()) {
      serial.addLog("[Upload] An upload is already in progress, please wait...");
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "Upload already running." };
    }

    if (options.openFiles().length === 0) {
      serial.addLog("[Upload Warning] No sketch open. Please create (Ctrl+N) or open a sketch first.");
      setIsConsoleOpen(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "No sketch open." };
    }

    const board = options.selectedBoard();
    const port = options.selectedPort();

    if (!board) {
      serial.addLog("[Error] Please select a target board first.");
      setIsConsoleOpen(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "No target board selected." };
    }
    if (!port) {
      serial.addLog("[Upload Error] No USB serial or OTA port selected. Please connect a board.");
      setIsConsoleOpen(true);
      options.setIsPortModalOpen(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: "No port selected." };
    }

    const downloadingLib = options.getActiveLibraryDownload?.();
    if (downloadingLib) {
      const msg = `${UPLOAD_STOPPED_PREFIX} Required library '${downloadingLib}' is currently downloading. Wait for it to finish, then click Upload again.`;
      serial.addLog(msg);
      setIsConsoleOpen(true);
      setLastUploadFailed(false);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: msg };
    }

    const effectiveFqbn = constructFullFqbn(board.fqbn, options.boardOptions?.() || {});
    const lowerFqbn = effectiveFqbn.toLowerCase();
    const isOtaUpload = Boolean(port.isOta || isOtaPort(port.port_name));
    const hasNoOtaPartition =
      lowerFqbn.includes("partitionscheme=huge_app") ||
      lowerFqbn.includes("partitionscheme=no_ota") ||
      lowerFqbn.includes("partitionscheme=noota_");

    if (isOtaUpload && hasNoOtaPartition) {
      const msg =
        "[OTA Partition Error] Selected Partition Scheme ('huge_app' / 'No OTA') has NO OTA partition. Click 'Config' next to the board selector, switch Partition Scheme to 'Minimal SPIFFS (with OTA)' or 'Default 4MB', and flash once over USB to write the OTA partition table.";
      serial.addLog(msg);
      setIsConsoleOpen(true);
      setLastUploadFailed(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: msg, error: msg };
    }

    const uploadOwnerFile = options.openFiles().find((f) => f.id === options.activeFileId());
    const uploadOwnerPath = uploadOwnerFile?.path || "";
    const uploadOwner: UploadOwnerTarget = {
      fileId: uploadOwnerFile?.id || options.activeFileId(),
      sketchDir: uploadOwnerPath ? getDirName(uploadOwnerPath) : "",
    };

    let otaPassword: string | undefined;
    if (isOtaUpload && port.authRequired) {
      const targetIp = port.ipAddress || extractOtaIp(port.port_name);
      const hasSaved = await getHasOtaPassword(targetIp);
      if (!hasSaved && options.onRequestOtaPassword) {
        const entered = await options.onRequestOtaPassword(port);
        if (entered === null) {
          serial.addLog("[Upload Cancelled] OTA authentication password prompt cancelled.");
          return { success: false, elapsed_ms: 0, stdout: "", stderr: "OTA password cancelled." };
        }
        otaPassword = entered;
      }
      if (isUploadOwnerClosed(uploadOwner, options.openFiles())) {
        serial.addLog("[Upload] Sketch closed — upload cancelled.");
        return { success: false, elapsed_ms: 0, stdout: "", stderr: "Upload cancelled.", error: "Cancelled" };
      }
    }

    const targetCode = typeof overrideCode === "string" ? overrideCode : options.getLiveCode();
    if (
      !isOtaUpload &&
      /ArduinoOTA\.begin\s*\(/.test(targetCode) &&
      hasNoOtaPartition
    ) {
      serial.addLog(
        "[OTA Warning] Sketch uses ArduinoOTA, but PartitionScheme is set to 'No OTA / huge_app'. Switch Partition Scheme in 'Config' to 'Minimal SPIFFS (with OTA)' or 'Default 4MB' before flashing via USB, otherwise wireless OTA updates will fail."
      );
    }
    setIsUploading(true);
    setIsCancellingUpload(false);
    setIsConsoleOpen(true);
    setLastUploadFailed(false);
    serial.addLog(`\n[Uploader] Preparing upload to ${board.name} on ${port.port_name} (${effectiveFqbn})...`);

    if (uploadAbortController) {
      uploadAbortController.abort();
    }
    const localController = new AbortController();
    uploadAbortController = localController;
    activeUploadOwner = uploadOwner;
    const currentSignal = localController.signal;
    const onExternalAbort = () => cancelUpload();
    signal?.addEventListener("abort", onExternalAbort, { once: true });
    didStreamUploadLogs = false;

    try {
      if (!isTauri()) {
        await stopSerialMonitor().catch((err: unknown) => {
          logger.debug("serial", "stop serial monitor failed", err);
        });
        serial.clearActiveMonitorConnection();
      }

      const currentFiles = gatherSketchFiles(targetCode);
      const activePath = options.openFiles().find((f) => f.id === options.activeFileId())?.path;

      const speedToUse = forcedSpeed !== undefined ? forcedSpeed : uploadSpeed();

      const result = await uploadSketch(
        targetCode,
        effectiveFqbn,
        port.port_name,
        currentFiles,
        (line) => {
          didStreamUploadLogs = true;
          serial.addLog(line);
        },
        speedToUse === "auto" ? undefined : speedToUse,
        currentSignal,
        activePath,
        otaPassword
      );

      if (!didStreamUploadLogs) {
        if (result.stdout) {
          serial.addLogs(result.stdout.split("\n").filter(Boolean));
        }
        if (result.stderr) {
          serial.addLogs(result.stderr.split("\n").filter(Boolean));
        }
      }

      if (result.success) {
        setLastUploadFailed(false);
        setLastAction("upload");
        setLastBuildSuccess(true);
        setLastElapsedMs(result.elapsed_ms);
      } else if (isUploadStoppedMessage(result.stderr)) {
        // Non-blocking core/library gate: keep Retry/Safe-Upload hidden and don't show "Upload failed in 0ms".
        setLastUploadFailed(false);
      } else {
        setLastUploadFailed(true);
        setLastAction("upload");
        setLastBuildSuccess(false);
        setLastElapsedMs(result.elapsed_ms);
      }
      return result;
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === "AbortError") {
        serial.addLog("[Upload] Upload cancelled.");
        setLastUploadFailed(false);
        return { success: false, elapsed_ms: 0, stdout: "", stderr: "Upload cancelled.", error: "Cancelled" };
      }
      const errMsg = getErrorMessage(e);
      if (currentSignal.aborted || isCancellationMessage(errMsg)) {
        serial.addLog("[Upload] Upload cancelled.");
        setLastUploadFailed(false);
        return { success: false, elapsed_ms: 0, stdout: "", stderr: "Upload cancelled.", error: "Cancelled" };
      }
      serial.addLog(`[Upload Error] ${errMsg}`);
      setLastUploadFailed(true);
      return { success: false, elapsed_ms: 0, stdout: "", stderr: errMsg, error: errMsg };
    } finally {
      signal?.removeEventListener("abort", onExternalAbort);
      if (uploadAbortController === localController) {
        uploadAbortController = null;
        activeUploadOwner = null;
      }
      serial.setIsMonitorPaused(false);
      setIsCancellingUpload(false);
      setIsUploading(false);
    }
  };

  return {
    isCompiling,
    isUploading,
    isCancellingUpload,
    uploadSpeed,
    setUploadSpeed,
    lastUploadFailed,
    logBuffer: serial.logBuffer,
    logVersion: serial.logVersion,
    getLogsSnapshot: serial.getLogsSnapshot,
    getLogsText: serial.getLogsText,
    rawSerialBytes: serial.rawSerialBytes,
    memoryReport: toolchain.memoryReport,
    plotterFrames: serial.plotterFrames,
    isConsoleOpen,
    setIsConsoleOpen: setConsoleOpenAndPersist,
    lastElapsedMs,
    lastBuildSuccess,
    ccacheUsed,
    lastAction,
    compileStatusText: toolchain.compileStatusText,
    backgroundStatusText: toolchain.backgroundStatusText,
    addLog: serial.addLog,
    handleClearLogs: serial.handleClearLogs,
    handleClearPlotter: serial.handleClearPlotter,
    handleCompile,
    handleUpload,
    cancelUpload,
    cancelUploadIfOwnerClosed,
    handleExplainError,
    baudRate: serial.baudRate,
    setBaudRate: serial.setBaudRate,
    lineEnding: serial.lineEnding,
    setLineEnding: serial.setLineEnding,
    autoScroll: serial.autoScroll,
    toggleAutoScroll: serial.toggleAutoScroll,
    showTimestamp: serial.showTimestamp,
    toggleTimestamp: serial.toggleTimestamp,
    handleSendSerial: serial.handleSendSerial,
    handleResetBoard: serial.handleResetBoard,
    detectedSketchBaud: serial.detectedSketchBaud,
    isPortTakenOver: serial.isPortTakenOver,
    setIsPortTakenOver: serial.setIsPortTakenOver,
  };
}
