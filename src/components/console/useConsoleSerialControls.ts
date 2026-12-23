import { createMemo, createSignal, type Accessor } from "solid-js";
import { resetTargetBoard, type SerialPortInfo } from "../../services/hardware";
import { detectBacktraceBlocks, type DecodedFrame } from "../../services/backtraceParser";
import {
  decodeBacktrace,
  pulseBoardReset,
  setSerialDtr,
  setSerialRts,
} from "../../services/memoryAnalyzer";
import {
  SETTINGS_KEYS,
  getJsonSetting,
  isStringArray,
  setJsonSetting,
} from "../../services/settingsStore";
import { getErrorMessage } from "../../services/utils";
import { sliceLogRange, type IndexedLogs } from "../../services/ui/logBuffer.ts";

export interface UseConsoleSerialControlsOptions {
  logs: Accessor<readonly string[] | IndexedLogs>;
  logVersion: Accessor<number>;
  isCompiling: Accessor<boolean>;
  isConsoleOpen: Accessor<boolean>;
  isTerminalView: Accessor<boolean>;
  selectedPort: Accessor<SerialPortInfo | null | undefined>;
  selectedBoardFqbn: Accessor<string | undefined>;
  onSendSerial: Accessor<((text: string) => void) | undefined>;
  onResetBoard: Accessor<(() => void) | undefined>;
}

/**
 * Manages DTR/RTS lines, target reset pulse, crash backtrace decoding,
 * and serial command input with persisted history.
 */
export function useConsoleSerialControls(options: UseConsoleSerialControlsOptions) {
  const [dtrLevel, setDtrLevel] = createSignal(false);
  const [rtsLevel, setRtsLevel] = createSignal(false);
  const [decodedFrames, setDecodedFrames] = createSignal<DecodedFrame[] | null>(null);
  const [backtraceError, setBacktraceError] = createSignal<string | null>(null);
  const [isDecodingBacktrace, setIsDecodingBacktrace] = createSignal(false);
  const [isResetting, setIsResetting] = createSignal(false);
  const [inputText, setInputText] = createSignal("");
  const [commandHistory, setCommandHistory] = createSignal<string[]>([]);
  let historyIndex = -1;
  let draftInput = "";

  const loadCommandHistory = () => {
    setCommandHistory(getJsonSetting(SETTINGS_KEYS.SERIAL_HISTORY, isStringArray, []).slice(-50));
  };

  const detectedBacktraces = createMemo(() => {
    if (options.isCompiling() || !options.isConsoleOpen() || !options.isTerminalView()) {
      return [];
    }
    void options.logVersion();
    const logs = options.logs();
    const len = logs.length;
    if (len === 0) return [];
    return detectBacktraceBlocks(sliceLogRange(logs, Math.max(0, len - 120), len));
  });

  const latestBacktrace = () => {
    const blocks = detectedBacktraces();
    return blocks.length > 0 ? blocks[blocks.length - 1] ?? null : null;
  };

  const handleDecodeLatestBacktrace = async () => {
    const bt = latestBacktrace();
    if (!bt || isDecodingBacktrace()) return;
    setIsDecodingBacktrace(true);
    setBacktraceError(null);
    try {
      const frames = await decodeBacktrace(bt.addresses, options.selectedBoardFqbn());
      setDecodedFrames(frames);
    } catch (e: unknown) {
      setBacktraceError(getErrorMessage(e) || "Failed to decode backtrace.");
    } finally {
      setIsDecodingBacktrace(false);
    }
  };

  const handleToggleDtr = async () => {
    const port = options.selectedPort();
    if (!port?.port_name) return;
    const next = !dtrLevel();
    try {
      await setSerialDtr(port.port_name, next);
      setDtrLevel(next);
    } catch (e: unknown) {
      setBacktraceError(getErrorMessage(e));
    }
  };

  const handleToggleRts = async () => {
    const port = options.selectedPort();
    if (!port?.port_name) return;
    const next = !rtsLevel();
    try {
      await setSerialRts(port.port_name, next);
      setRtsLevel(next);
    } catch (e: unknown) {
      setBacktraceError(getErrorMessage(e));
    }
  };

  const handleReset = async () => {
    if (isResetting()) return;
    setIsResetting(true);
    const port = options.selectedPort();
    const fallbackReset = options.onResetBoard();
    try {
      if (port?.port_name) {
        await pulseBoardReset(port.port_name);
      } else if (fallbackReset) {
        fallbackReset();
      }
    } catch {
      if (fallbackReset) {
        fallbackReset();
      } else if (port?.port_name) {
        await resetTargetBoard(port.port_name).catch(() => {});
      }
    } finally {
      setTimeout(() => setIsResetting(false), 600);
    }
  };

  const handleSend = (e?: Event) => {
    if (e) e.preventDefault();
    const text = inputText();
    if (!text.trim() || !options.selectedPort()) return;

    setCommandHistory((prev) => {
      const next = prev.filter((cmd) => cmd !== text);
      next.push(text);
      if (next.length > 50) next.shift();
      setJsonSetting(SETTINGS_KEYS.SERIAL_HISTORY, next);
      return next;
    });

    historyIndex = -1;
    draftInput = "";
    options.onSendSerial()?.(text);
    setInputText("");
  };

  const handleInputKeyDown = (e: KeyboardEvent) => {
    const history = commandHistory();
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      if (historyIndex === -1) draftInput = inputText();
      if (historyIndex + 1 < history.length) {
        historyIndex++;
        setInputText(history[history.length - 1 - historyIndex] ?? "");
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (history.length === 0) return;
      if (historyIndex > 0) {
        historyIndex--;
        setInputText(history[history.length - 1 - historyIndex] ?? "");
      } else if (historyIndex === 0) {
        historyIndex = -1;
        setInputText(draftInput);
      }
    } else if (e.key === "Escape") {
      setInputText("");
      historyIndex = -1;
    }
  };

  return {
    dtrLevel,
    rtsLevel,
    decodedFrames,
    setDecodedFrames,
    backtraceError,
    isDecodingBacktrace,
    isResetting,
    inputText,
    setInputText,
    loadCommandHistory,
    latestBacktrace,
    handleDecodeLatestBacktrace,
    handleToggleDtr,
    handleToggleRts,
    handleReset,
    handleSend,
    handleInputKeyDown,
  };
}
