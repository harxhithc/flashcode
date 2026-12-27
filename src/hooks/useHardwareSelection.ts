import { createSignal, createMemo, onMount, onCleanup } from "solid-js";
import type { BoardConfigOption, BoardInfo, SerialPortInfo } from "../services/hardware";
import {
  arePortListsEqual,
  detectUsbPorts,
  getDefaultBoards,
  getBoardOptions,
  loadCachedBoardInfo,
  mergeFreshUsbPorts,
  reconcilePortList,
  saveCachedBoardInfo,
} from "../services/hardware";
import { discoverOtaDevices, isOtaPort, mergePortTargets } from "../services/ota.ts";
import {
  installOrUpdateCore,
  manageAdditionalBoardUrls,
  CORE_ECOSYSTEM_PRESETS,
} from "../services/cores";
import { analyzeBoardMismatch } from "../services/boardDiagnostics";
import {
  detectBoardFamily,
  getBaseFqbn,
  resolveBestMatchingBoard,
} from "../services/fqbn.ts";
import { emitEvent, listenEvent } from "../services/ipc.ts";
import { getErrorMessage, isTauri } from "../services/utils";
import { logger } from "../services/logger.ts";
import { endPerfTimer, markPerf, startPerfTimer } from "../services/perfTrace.ts";
import {
  SETTINGS_KEYS,
  boardOptionsKey,
  getJsonSetting,
  getStringSetting,
  isRecordString,
  isStringArray,
  setJsonSetting,
  setStringSetting,
} from "../services/settingsStore";
import type { OpenFileItem } from "../components/TopBar";
import type { ErrorTranslationResponse } from "../types/api.ts";

const MAX_RECENT_BOARDS = 5;

export interface UseHardwareSelectionOptions {
  code: () => string;
  openFiles: () => OpenFileItem[];
  activeFileId: () => string;
  activeSketchDir: () => string;
  isCompiling: () => boolean;
  isUploading: () => boolean;
  addLog: (msg: string) => void;
  setActiveError: (err: ErrorTranslationResponse | null) => void;
  openBoardsTab: () => void;
}

export function useHardwareSelection(options: UseHardwareSelectionOptions) {
  const cachedBoard = loadCachedBoardInfo();
  const [boards, setBoards] = createSignal<BoardInfo[]>(cachedBoard ? [cachedBoard] : []);
  const [selectedBoard, setSelectedBoard] = createSignal<BoardInfo | null>(cachedBoard);
  const [recentBoardFqbns, setRecentBoardFqbns] = createSignal<string[]>(
    getJsonSetting(SETTINGS_KEYS.RECENT_BOARDS, isStringArray, []).slice(0, MAX_RECENT_BOARDS)
  );
  const recentBoards = createMemo(() => {
    const byFqbn = new Map(boards().map((board) => [board.fqbn, board]));
    return recentBoardFqbns().flatMap((fqbn) => {
      const board = byFqbn.get(fqbn);
      return board ? [board] : [];
    });
  });
  const [boardConfigOptions, setBoardConfigOptions] = createSignal<BoardConfigOption[]>([]);
  const [selectedBoardOptions, setSelectedBoardOptions] = createSignal<Record<string, string>>({});
  const [isLoadingBoardOptions, setIsLoadingBoardOptions] = createSignal(false);

  const [ports, setPorts] = createSignal<SerialPortInfo[]>([]);
  const [selectedPort, setSelectedPort] = createSignal<SerialPortInfo | null>(null);
  const [dismissedMismatchKey, setDismissedMismatchKey] = createSignal<string | null>(null);
  const [isInstallingCore, setIsInstallingCore] = createSignal(false);

  let coreInstallQueue: Promise<void> = Promise.resolve();
  let boardOptionsReqSeq = 0;
  let usbSyncSeq = 0;
  let hasCompletedInitialPortScan = false;
  let portPollTimer: ReturnType<typeof setTimeout> | null = null;
  const unlisteners: Array<() => void> = [];
  let isDestroyed = false;
  let shellReadySent = false;

  const notifyShellReady = () => {
    if (shellReadySent || !isTauri()) return;
    shellReadySent = true;
    const fire = () => {
      void emitEvent("ui-shell-ready").catch((err: unknown) => {
        logger.debug("startup", "ui-shell-ready emit failed", err);
      });
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(fire));
    } else {
      fire();
    }
  };

  const loadBoardOptions = async (baseFqbn: string) => {
    const reqId = ++boardOptionsReqSeq;
    const optsT0 = startPerfTimer();
    setIsLoadingBoardOptions(true);
    try {
      const opts = await getBoardOptions(baseFqbn);
      if (reqId !== boardOptionsReqSeq) return;
      setBoardConfigOptions(opts);
      endPerfTimer("ui.board_options_loaded", optsT0);

      const saved = getJsonSetting(boardOptionsKey(baseFqbn), isRecordString, {});
      const active: Record<string, string> = {};
      for (const opt of opts) {
        const savedVal = saved[opt.option];
        if (savedVal !== undefined) {
          active[opt.option] = savedVal;
        } else if (opt.defaultValue) {
          active[opt.option] = opt.defaultValue;
        }
      }
      setSelectedBoardOptions(active);
    } catch {
      if (reqId !== boardOptionsReqSeq) return;
      setBoardConfigOptions([]);
      setSelectedBoardOptions({});
    } finally {
      if (reqId === boardOptionsReqSeq) setIsLoadingBoardOptions(false);
    }
  };

  const handleBoardOptionsChange = (newOpts: Record<string, string>) => {
    setSelectedBoardOptions(newOpts);
    const b = selectedBoard();
    if (b?.fqbn) {
      const baseFqbn = getBaseFqbn(b.fqbn);
      setJsonSetting(boardOptionsKey(baseFqbn), newOpts);
    }
  };

  const handleResetBoardOptionsDefaults = () => {
    const b = selectedBoard();
    if (b?.fqbn) {
      const baseFqbn = getBaseFqbn(b.fqbn);
      setStringSetting(boardOptionsKey(baseFqbn), null);
    }
  };

  const selectBoard = (b: BoardInfo | null) => {
    const prevBase = selectedBoard()?.fqbn ? getBaseFqbn(selectedBoard()!.fqbn) : "";
    const nextBase = b?.fqbn ? getBaseFqbn(b.fqbn) : "";
    if (prevBase !== nextBase) {
      // Clear previous board flags synchronously so immediate compiles never inherit stale options.
      setBoardConfigOptions([]);
      setSelectedBoardOptions({});
    }
    setSelectedBoard(b);
    saveCachedBoardInfo(b);
    if (b?.fqbn) {
      setStringSetting(SETTINGS_KEYS.SELECTED_BOARD_FQBN, b.fqbn);
      const recentFqbns = [
        b.fqbn,
        ...recentBoardFqbns().filter((fqbn) => fqbn !== b.fqbn),
      ].slice(0, MAX_RECENT_BOARDS);
      setRecentBoardFqbns(recentFqbns);
      setJsonSetting(SETTINGS_KEYS.RECENT_BOARDS, recentFqbns);
      void loadBoardOptions(nextBase);
    } else {
      boardOptionsReqSeq += 1;
      setBoardConfigOptions([]);
      setSelectedBoardOptions({});
    }
  };

  const selectPort = (p: SerialPortInfo | null) => {
    const prevName = selectedPort()?.port_name ?? "";
    const nextName = p?.port_name ?? "";
    if (prevName !== nextName || (p === null) !== (selectedPort() === null)) {
      setSelectedPort(p);
    }
    if (nextName && nextName !== prevName) {
      setStringSetting(SETTINGS_KEYS.SELECTED_PORT_NAME, nextName);
    }
  };

  const applyDetectedPorts = (detected: SerialPortInfo[], emitLogs: boolean) => {
    const savedPort = getStringSetting(SETTINGS_KEYS.SELECTED_PORT_NAME, "");
    const reconciled = reconcilePortList(ports(), detected, selectedPort(), savedPort);
    if (reconciled.changed) {
      setPorts(reconciled.ports);
    }
    selectPort(reconciled.nextSelected);
    if (emitLogs && reconciled.changed) {
      for (const added of reconciled.added) {
        options.addLog(
          `[Hardware] Microcontroller connected: ${added.port_name} (${added.description})`
        );
      }
      for (const removed of reconciled.removed) {
        options.addLog(`[Hardware] Microcontroller on ${removed.port_name} disconnected.`);
      }
    }
  };

  const refreshUsbPortsOnly = async (emitLogs: boolean) => {
    const reqId = ++usbSyncSeq;
    try {
      const usbPorts = await detectUsbPorts();
      if (isDestroyed || reqId !== usbSyncSeq) return;
      applyDetectedPorts(mergeFreshUsbPorts(ports(), usbPorts), emitLogs);
    } catch {
      // Non-fatal serial port detection failure
    }
  };

  const refreshPorts = async (silent = false) => {
    const emitLogs = hasCompletedInitialPortScan;
    const usbTask = refreshUsbPortsOnly(emitLogs);
    const otaTask = isTauri()
      ? discoverOtaDevices(!silent)
          .then((otaDevices) => {
            if (isDestroyed) return;
            const currentUsb = ports().filter((p) => !p.isOta && !isOtaPort(p.port_name));
            applyDetectedPorts(mergePortTargets(currentUsb, otaDevices), false);
          })
          .catch(() => {})
      : Promise.resolve();
    await Promise.all([usbTask, otaTask]);
    hasCompletedInitialPortScan = true;
  };

  const boardMismatch = createMemo(() => {
    const diag = analyzeBoardMismatch(options.code(), selectedBoard());
    if (!diag) return null;
    const key = `${selectedBoard()?.fqbn || ""}->${diag.detectedFamily}`;
    return dismissedMismatchKey() === key ? null : { ...diag, key };
  });

  const handleSwitchBoardByHint = (
    fqbnHint: string,
    opts?: { skipPrewarm?: boolean; openDrawerOnMiss?: boolean }
  ): BoardInfo | null => {
    const family = detectBoardFamily(fqbnHint);
    const target = resolveBestMatchingBoard(boards(), fqbnHint);

    if (target) {
      selectBoard(target);
      options.setActiveError(null);
      setDismissedMismatchKey(null);
      options.addLog(`[Smart Board] Switched target board to ${target.name} (${target.fqbn}).`);
      return target;
    }
    if (opts?.openDrawerOnMiss !== false) {
      options.openBoardsTab();
    }
    options.addLog(
      `[Smart Board] No matching '${family === "uno" ? "AVR" : fqbnHint}' board installed yet. Select or install the core in Board Manager.`
    );
    return null;
  };

  const handleInstallCore = (platformId: string): Promise<void> => {
    if (isInstallingCore()) {
      options.addLog(`[Board Setup] Queuing '${platformId}' behind active installation...`);
    }
    coreInstallQueue = coreInstallQueue.then(async () => {
      setIsInstallingCore(true);
      options.setActiveError(null);
      options.addLog(`[Board Setup] Installing hardware platform '${platformId}'...`);
      try {
        const preset = CORE_ECOSYSTEM_PRESETS.find((c) => c.id === platformId);
        if (preset?.indexUrl) {
          await manageAdditionalBoardUrls("add", preset.indexUrl);
        }
        await installOrUpdateCore(
          platformId,
          undefined,
          options.activeSketchDir() || undefined,
          selectedBoard()?.fqbn
        );
        const updatedBoards = await getDefaultBoards();
        if (updatedBoards.length > 0) setBoards(updatedBoards);
        options.addLog(`[Board Setup] Successfully installed '${platformId}'. Click Verify to build.`);
      } catch (err: unknown) {
        options.addLog(
          `[Board Setup Error] Failed to install '${platformId}': ${getErrorMessage(err)}`
        );
        options.openBoardsTab();
      } finally {
        setIsInstallingCore(false);
      }
    });
    return coreInstallQueue;
  };

  const handleWindowFocus = () => {
    void refreshUsbPortsOnly(hasCompletedInitialPortScan);
  };

  const handleVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      void refreshUsbPortsOnly(hasCompletedInitialPortScan);
    }
  };

  onMount(async () => {
    const registerListener = <T,>(eventName: string, handler: (payload: T) => void) => {
      listenEvent<T>(eventName, handler)
        .then((unlisten) => {
          if (isDestroyed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch((err: unknown) => {
          logger.warn("hardware", `Failed to register ${eventName} listener`, err);
        });
    };

    if (isTauri()) {
      registerListener<BoardInfo[]>("boards-updated", (updatedBoards) => {
        if (!Array.isArray(updatedBoards) || updatedBoards.length === 0) return;
        setBoards(updatedBoards);
        const savedFqbn = getStringSetting(SETTINGS_KEYS.SELECTED_BOARD_FQBN, "");
        if (savedFqbn && selectedBoard()?.fqbn !== savedFqbn) {
          const matched = updatedBoards.find((b) => b.fqbn === savedFqbn);
          if (matched) selectBoard(matched);
        }
      });

      // Register hotplug listeners before the initial scan so no plug/unplug events are dropped.
      registerListener<SerialPortInfo[]>("serial-ports-updated", (usbPorts) => {
        if (!Array.isArray(usbPorts)) return;
        usbSyncSeq += 1;
        applyDetectedPorts(mergeFreshUsbPorts(ports(), usbPorts), hasCompletedInitialPortScan);
      });

      registerListener<string>("serial-disconnected", () => {
        void refreshUsbPortsOnly(hasCompletedInitialPortScan);
      });
    }

    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleWindowFocus);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    const boardsT0 = startPerfTimer();
    const boardsPromise = getDefaultBoards()
      .then((defaultBoards) => {
        endPerfTimer("ui.boards_loaded", boardsT0);
        markPerf("ui.boards_loaded");
        setBoards(defaultBoards);
        if (defaultBoards.length > 0) {
          const firstBoard = defaultBoards[0] ?? null;
          const savedFqbn = getStringSetting(SETTINGS_KEYS.SELECTED_BOARD_FQBN, "");
          const boardToSelect =
            (savedFqbn ? defaultBoards.find((b) => b.fqbn === savedFqbn) : undefined) ?? firstBoard;

          selectBoard(boardToSelect);
        }
      })
      .catch((e: unknown) => {
        options.addLog(`[Error] Failed to load boards: ${e}`);
      });

    const portsT0 = startPerfTimer();
    await Promise.all([
      boardsPromise,
      refreshPorts(true).then(() => {
        endPerfTimer("ui.ports_loaded", portsT0);
        markPerf("ui.ports_loaded");
      }),
    ]);
    notifyShellReady();

    if (!isTauri()) {
      let portPollDelay = 2500;
      const scheduleNextCheck = () => {
        if (isDestroyed) return;
        portPollTimer = setTimeout(async () => {
          const prev = ports();
          await refreshUsbPortsOnly(true);
          portPollDelay = arePortListsEqual(prev, ports())
            ? Math.min(Math.round(portPollDelay * 1.3), 4000)
            : 2500;
          scheduleNextCheck();
        }, portPollDelay);
      };
      scheduleNextCheck();
    }
  });

  onCleanup(() => {
    isDestroyed = true;
    while (unlisteners.length > 0) {
      unlisteners.pop()?.();
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", handleWindowFocus);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (portPollTimer) {
      clearTimeout(portPollTimer);
      portPollTimer = null;
    }
  });

  return {
    boards,
    setBoards,
    selectedBoard,
    recentBoards,
    boardConfigOptions,
    selectedBoardOptions,
    isLoadingBoardOptions,
    ports,
    selectedPort,
    isInstallingCore,
    boardMismatch,
    setDismissedMismatchKey,
    loadBoardOptions,
    selectBoard,
    selectPort,
    handleBoardOptionsChange,
    handleResetBoardOptionsDefaults,
    refreshPorts,
    handleSwitchBoardByHint,
    handleInstallCore,
  };
}
