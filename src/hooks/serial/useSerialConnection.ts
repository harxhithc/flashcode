import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import type { SerialPortInfo } from "../../services/hardware";
import {
  resetTargetBoard,
  sendSerialData,
  startSerialMonitor,
  stopSerialMonitor,
} from "../../services/hardware";
import { logger } from "../../services/logger.ts";
import { getErrorMessage } from "../../services/utils";
import {
  SETTINGS_KEYS,
  getBooleanSetting,
  getNumberSetting,
  getStringSetting,
  normalizeLineEndingMode,
  setBooleanSetting,
  setNumberSetting,
  setStringSetting,
  type LineEndingMode,
} from "../../services/settingsStore";

export interface UseSerialConnectionOptions {
  selectedPort: Accessor<SerialPortInfo | null>;
  isConsoleOpen: Accessor<boolean>;
  isUploading: Accessor<boolean>;
  addLog: (msg: string) => void;
  resetPlotterAccumulator: () => void;
}

/**
 * Manages serial port connection lifecycle, baud/line-ending settings,
 * auto-reconnect timers, TX sending, and hardware board reset.
 */
export function useSerialConnection(options: UseSerialConnectionOptions) {
  const [baudRate, setBaudRate] = createSignal<number>(115200);
  const [lineEnding, setLineEnding] = createSignal<LineEndingMode>("crlf");
  const [autoScroll, setAutoScroll] = createSignal<boolean>(
    getBooleanSetting(SETTINGS_KEYS.SERIAL_AUTO_SCROLL, true)
  );
  const [showTimestamp, setShowTimestamp] = createSignal<boolean>(false);
  const [isPortTakenOver, setIsPortTakenOver] = createSignal(false);
  const [isMonitorPaused, setIsMonitorPaused] = createSignal(false);

  let activeMonitorPort: string | null = null;
  let activeMonitorBaud: number | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearActiveMonitorConnection = () => {
    activeMonitorPort = null;
    activeMonitorBaud = null;
  };

  const loadPersistedSettings = () => {
    setBaudRate(getNumberSetting(SETTINGS_KEYS.SERIAL_BAUD_RATE, 115200, 300, 10_000_000));
    const savedEnding = getStringSetting(SETTINGS_KEYS.SERIAL_LINE_ENDING, "crlf");
    const normalizedEnding = normalizeLineEndingMode(savedEnding);
    setLineEnding(normalizedEnding);
    if (savedEnding !== normalizedEnding) {
      setStringSetting(SETTINGS_KEYS.SERIAL_LINE_ENDING, normalizedEnding);
    }
    setAutoScroll(getBooleanSetting(SETTINGS_KEYS.SERIAL_AUTO_SCROLL, true));
    setShowTimestamp(getBooleanSetting(SETTINGS_KEYS.SERIAL_SHOW_TIMESTAMP, false));
  };

  createEffect(() => {
    const port = options.selectedPort();
    const open = options.isConsoleOpen();
    const uploading = options.isUploading();
    const paused = isMonitorPaused();
    const baud = baudRate();

    if (uploading || paused) return;

    clearReconnectTimer();

    if (open && port && !port.isOta && !port.port_name.startsWith("ota://")) {
      if (activeMonitorPort !== port.port_name || activeMonitorBaud !== baud) {
        setIsPortTakenOver(false);
        const isBaudOnlySwitch = activeMonitorPort === port.port_name && activeMonitorBaud !== null;
        activeMonitorPort = port.port_name;
        activeMonitorBaud = baud;

        if (isBaudOnlySwitch) {
          startSerialMonitor(port.port_name, baud)
            .then((ok) => {
              if (ok) {
                setIsPortTakenOver(false);
                options.addLog(`[Serial Monitor] Switched to ${baud} baud`);
              }
            })
            .catch((err) => {
              const errStr = String(err);
              if (errStr.includes("PORT_UPLOADING")) return;
              if (errStr.includes("PORT_LOCKED")) setIsPortTakenOver(true);
              options.addLog(`[Serial Monitor Error] Could not switch baud rate: ${err}`);
            });
        } else {
          reconnectTimer = setTimeout(() => {
            if (options.isUploading() || isMonitorPaused()) return;
            startSerialMonitor(port.port_name, baud)
              .then((ok) => {
                if (ok) {
                  setIsPortTakenOver(false);
                  options.addLog(`[Serial Monitor] Connected to ${port.port_name} at ${baud} baud`);
                }
              })
              .catch((err) => {
                const errStr = String(err);
                if (errStr.includes("PORT_UPLOADING")) return;
                if (errStr.includes("PORT_LOCKED")) setIsPortTakenOver(true);
                options.addLog(
                  `[Serial Monitor Error] Could not connect to ${port.port_name}: ${err}`
                );
              });
          }, 100);
        }
      }
    } else if (activeMonitorPort !== null) {
      clearActiveMonitorConnection();
      stopSerialMonitor().catch((err: unknown) => {
        logger.debug("serial", "stop serial monitor failed", err);
      });
    }
  });

  onCleanup(() => {
    clearReconnectTimer();
    stopSerialMonitor().catch((err: unknown) => {
      logger.debug("serial", "stop serial monitor failed", err);
    });
  });

  const handlePaused = (port: string, baud: number) => {
    clearReconnectTimer();
    setIsMonitorPaused(true);
    activeMonitorPort = port;
    activeMonitorBaud = baud;
  };

  const handleResumed = (port: string, baud: number, error?: string) => {
    setIsMonitorPaused(false);
    if (error) {
      clearActiveMonitorConnection();
    } else {
      activeMonitorPort = port;
      activeMonitorBaud = baud;
    }
  };

  const handleDisconnected = () => {
    if (options.isUploading() || isMonitorPaused()) return;
    clearActiveMonitorConnection();
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      const p = options.selectedPort();
      if (
        p &&
        !p.isOta &&
        !p.port_name.startsWith("ota://") &&
        options.isConsoleOpen() &&
        !options.isUploading() &&
        !isMonitorPaused() &&
        !isPortTakenOver()
      ) {
        activeMonitorPort = p.port_name;
        activeMonitorBaud = baudRate();
        startSerialMonitor(p.port_name, baudRate()).catch((err: unknown) => {
          logger.warn("serial", "auto-reconnect serial monitor failed", err);
        });
      }
    }, 800);
  };

  const handlePortTakenOver = () => {
    clearReconnectTimer();
    clearActiveMonitorConnection();
    setIsPortTakenOver(true);
  };

  const handleBaudRateChange = (newBaud: number) => {
    setBaudRate(newBaud);
    setNumberSetting(SETTINGS_KEYS.SERIAL_BAUD_RATE, newBaud);
  };

  const handleLineEndingChange = (ending: LineEndingMode) => {
    setLineEnding(ending);
    setStringSetting(SETTINGS_KEYS.SERIAL_LINE_ENDING, ending);
  };

  const handleToggleAutoScroll = () => {
    setAutoScroll((prev) => {
      const next = !prev;
      setBooleanSetting(SETTINGS_KEYS.SERIAL_AUTO_SCROLL, next);
      return next;
    });
  };

  const handleToggleTimestamp = () => {
    setShowTimestamp((prev) => {
      const next = !prev;
      setBooleanSetting(SETTINGS_KEYS.SERIAL_SHOW_TIMESTAMP, next);
      return next;
    });
  };

  const handleSendSerial = async (rawText: string) => {
    if (!rawText.trim()) return;
    if (!options.selectedPort()) {
      options.addLog("[Serial Error] Cannot send message: No serial port connected.");
      return;
    }

    let suffix = "\r\n";
    if (lineEnding() === "lf") suffix = "\n";
    else if (lineEnding() === "cr") suffix = "\r";
    else if (lineEnding() === "none") suffix = "";

    options.addLog(`[TX] ${rawText}`);
    try {
      await sendSerialData(rawText + suffix);
    } catch (e) {
      options.addLog(`[Serial TX Error] Failed to send: ${e}`);
    }
  };

  const handleResetBoard = async () => {
    const port = options.selectedPort();
    options.resetPlotterAccumulator();
    options.addLog("[Serial Monitor] Pulsing hardware reset (DTR/RTS)...");
    try {
      const ok = await resetTargetBoard(port?.port_name);
      options.addLog(
        ok
          ? "[Serial Monitor] Target board reset triggered."
          : "[Serial Error] Failed to pulse target board reset."
      );
    } catch (e: unknown) {
      options.addLog(`[Serial Error] Hardware reset error: ${getErrorMessage(e)}`);
    }
  };

  return {
    baudRate,
    setBaudRate: handleBaudRateChange,
    lineEnding,
    setLineEnding: handleLineEndingChange,
    autoScroll,
    toggleAutoScroll: handleToggleAutoScroll,
    showTimestamp,
    toggleTimestamp: handleToggleTimestamp,
    isPortTakenOver,
    setIsPortTakenOver,
    setIsMonitorPaused,
    loadPersistedSettings,
    handlePaused,
    handleResumed,
    handleDisconnected,
    handlePortTakenOver,
    handleSendSerial,
    handleResetBoard,
    clearActiveMonitorConnection,
  };
}
