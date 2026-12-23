import { createSignal, onCleanup, type Accessor } from "solid-js";
import type { SerialPortInfo } from "../../services/hardware";
import { logger } from "../../services/logger.ts";
import { listenEvent } from "../../services/ipc.ts";
import { isTauri } from "../../services/utils";
import {
  recordAddLog,
  recordIpcEvent,
  startPerfTimer,
} from "../../services/perfTrace.ts";
import {
  PlotterFrame,
  SerialLineAccumulator,
  parsePlotterLine,
} from "../../services/serialPlotterParser";
import { DEFAULT_MAX_LOGS, LogRingBuffer } from "../../services/ui/logBuffer.ts";

const MAX_PLOTTER_FRAMES = 2000;
const FLUSH_INTERVAL_MS = 32;

function formatTimestamp(): string {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, "0");
  const m = String(now.getMinutes()).padStart(2, "0");
  const s = String(now.getSeconds()).padStart(2, "0");
  const ms = String(now.getMilliseconds()).padStart(3, "0");
  return `[${h}:${m}:${s}.${ms}] `;
}

export interface UseSerialEventsOptions {
  selectedPort: Accessor<SerialPortInfo | null>;
  isConsoleOpen: Accessor<boolean>;
  isUploading: Accessor<boolean>;
  showTimestamp: Accessor<boolean>;
  onPaused: (port: string, baudRate: number) => void;
  onResumed: (port: string, baudRate: number, error?: string) => void;
  onDisconnected: () => void;
  onPortTakenOver: (port: string) => void;
}

/**
 * Owns O(1) ring-buffered log storage, raw byte/plotter buffers, CRLF+timestamp
 * line accumulation, frame-batched appends, and Tauri serial event listeners.
 */
export function useSerialEvents(options: UseSerialEventsOptions) {
  const logBuffer = new LogRingBuffer(DEFAULT_MAX_LOGS);
  const [logVersion, setLogVersion] = createSignal(0);
  const [rawSerialBytes, setRawSerialBytes] = createSignal<number[]>([]);
  const [plotterFrames, setPlotterFrames] = createSignal<PlotterFrame[]>([]);

  let partialLine = "";
  let pendingCR = false;
  let lineStartedWithTimestamp = false;
  let incomingSerialBuffer: string[] = [];
  let incomingRawBytes: number[] = [];
  let pendingBatchLogs: string[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let batchFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const plotterAccumulator = new SerialLineAccumulator();
  let nextPlotterSeq = 1;
  let isDisposed = false;
  const unlisteners: Array<() => void> = [];

  const bumpLogVersion = () => {
    setLogVersion((v) => v + 1);
  };

  const resetPlotterAccumulator = () => {
    plotterAccumulator.reset();
  };

  const drainSerialIntoRing = (): boolean => {
    if (incomingRawBytes.length > 0) {
      const batch =
        incomingRawBytes.length > 32768
          ? incomingRawBytes.slice(incomingRawBytes.length - 32768)
          : incomingRawBytes;
      incomingRawBytes = [];
      setRawSerialBytes((prev) => {
        if (batch.length >= 32768) return batch;
        const keep = Math.max(0, 32768 - batch.length);
        const head = prev.length > keep ? prev.slice(prev.length - keep) : prev;
        return head.concat(batch);
      });
    }
    if (incomingSerialBuffer.length === 0) return false;

    const text = incomingSerialBuffer.join("");
    incomingSerialBuffer = [];

    const completedLines = plotterAccumulator.pushChunk(text);
    if (completedLines.length > 0) {
      const now = Date.now();
      const newFrames: PlotterFrame[] = [];
      for (const line of completedLines) {
        const points = parsePlotterLine(line);
        if (points.length > 0) {
          const values: Record<string, number> = {};
          for (const pt of points) values[pt.name] = pt.value;
          newFrames.push({ seq: nextPlotterSeq++, ts: now, values });
        }
      }
      if (newFrames.length > 0) {
        setPlotterFrames((prev) => {
          const combined = prev.length === 0 ? newFrames : [...prev, ...newFrames];
          return combined.length > MAX_PLOTTER_FRAMES
            ? combined.slice(combined.length - MAX_PLOTTER_FRAMES)
            : combined;
        });
      }
    }

    let hasPartialOnStack = partialLine !== "" && logBuffer.length > 0;
    const addTimestamp = options.showTimestamp();
    let changed = false;

    const commitPartial = () => {
      if (partialLine === "") return;
      if (hasPartialOnStack && logBuffer.length > 0) {
        logBuffer.replaceLast(partialLine);
      } else {
        logBuffer.push(partialLine);
        hasPartialOnStack = true;
      }
      changed = true;
    };

    let pos = 0;
    const len = text.length;
    while (pos < len) {
      if (pendingCR) {
        pendingCR = false;
        if (text.charCodeAt(pos) === 10) {
          hasPartialOnStack = false;
          partialLine = "";
          lineStartedWithTimestamp = false;
          pos++;
          continue;
        } else {
          partialLine = "";
          lineStartedWithTimestamp = false;
        }
      }

      const nextLF = text.indexOf("\n", pos);
      const nextCR = text.indexOf("\r", pos);
      const sep =
        nextLF !== -1 && nextCR !== -1
          ? Math.min(nextLF, nextCR)
          : nextLF !== -1
            ? nextLF
            : nextCR;

      const end = sep === -1 ? len : sep;
      if (end > pos) {
        if (partialLine === "" && addTimestamp && !lineStartedWithTimestamp) {
          partialLine = formatTimestamp();
          lineStartedWithTimestamp = true;
        }
        partialLine += text.slice(pos, end);
        commitPartial();
      }

      if (sep === -1) break;

      if (text.charCodeAt(sep) === 13) {
        if (sep + 1 < len) {
          if (text.charCodeAt(sep + 1) === 10) {
            hasPartialOnStack = false;
            partialLine = "";
            lineStartedWithTimestamp = false;
            pos = sep + 2;
          } else {
            partialLine = "";
            lineStartedWithTimestamp = false;
            pos = sep + 1;
          }
        } else {
          pendingCR = true;
          pos = sep + 1;
        }
      } else {
        hasPartialOnStack = false;
        partialLine = "";
        lineStartedWithTimestamp = false;
        pos = sep + 1;
      }
    }

    return changed;
  };

  const resetPartialLineState = () => {
    partialLine = "";
    pendingCR = false;
    lineStartedWithTimestamp = false;
  };

  const drainPendingBatchIntoRing = (): boolean => {
    if (batchFlushTimer !== null) {
      clearTimeout(batchFlushTimer);
      batchFlushTimer = null;
    }
    if (pendingBatchLogs.length === 0) return false;
    const batch = pendingBatchLogs;
    pendingBatchLogs = [];
    resetPartialLineState();
    logBuffer.pushMany(batch);
    return true;
  };

  const flushSerialBuffer = () => {
    flushTimer = null;
    if (drainSerialIntoRing()) {
      bumpLogVersion();
    }
  };

  const flushPendingBatch = () => {
    batchFlushTimer = null;
    const t0 = startPerfTimer();
    const serialChanged = drainSerialIntoRing();
    const batchChanged = drainPendingBatchIntoRing();
    if (serialChanged || batchChanged) {
      bumpLogVersion();
    }
    if (t0 !== 0 && batchChanged) {
      recordAddLog(performance.now() - t0, logBuffer.length, 0);
    }
  };

  const scheduleFlush = () => {
    if (!flushTimer) {
      flushTimer = setTimeout(flushSerialBuffer, FLUSH_INTERVAL_MS);
    }
  };

  const appendSerialChunk = (chunk: string) => {
    if (!chunk) return;
    if (pendingBatchLogs.length > 0) {
      drainPendingBatchIntoRing();
    }
    incomingSerialBuffer.push(chunk);
    scheduleFlush();
  };

  const handleClearLogs = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (batchFlushTimer !== null) {
      clearTimeout(batchFlushTimer);
      batchFlushTimer = null;
    }
    incomingSerialBuffer = [];
    pendingBatchLogs = [];
    resetPartialLineState();
    logBuffer.clear();
    bumpLogVersion();
  };

  const handleClearPlotter = () => {
    plotterAccumulator.reset();
    setPlotterFrames([]);
  };

  const addLog = (msg: string) => {
    const t0 = startPerfTimer();
    drainSerialIntoRing();
    drainPendingBatchIntoRing();
    resetPartialLineState();
    logBuffer.push(msg);
    bumpLogVersion();
    if (t0 !== 0) {
      recordAddLog(performance.now() - t0, logBuffer.length, 0);
    }
  };

  const addLogs = (msgs: readonly string[]) => {
    if (msgs.length === 0) return;
    const t0 = startPerfTimer();
    drainSerialIntoRing();
    drainPendingBatchIntoRing();
    resetPartialLineState();
    logBuffer.pushMany(msgs);
    bumpLogVersion();
    if (t0 !== 0) {
      recordAddLog(performance.now() - t0, logBuffer.length, 0);
    }
  };

  const enqueueLogs = (msgs: readonly string[]) => {
    if (msgs.length === 0) return;
    if (incomingSerialBuffer.length > 0) {
      drainSerialIntoRing();
    }
    for (let i = 0; i < msgs.length; i++) {
      const msg = msgs[i];
      if (msg !== undefined) pendingBatchLogs.push(msg);
    }
    if (batchFlushTimer === null) {
      batchFlushTimer = setTimeout(flushPendingBatch, FLUSH_INTERVAL_MS);
    }
  };

  const getLogsSnapshot = (): string[] =>
    pendingBatchLogs.length > 0 ? logBuffer.toArray().concat(pendingBatchLogs) : logBuffer.toArray();

  const getLogsText = (): string => getLogsSnapshot().join("\n");

  const registerSerialListeners = () => {
    if (!isTauri()) return;
    const registerListener = <T,>(eventName: string, handler: (payload: T) => void) => {
      listenEvent<T>(eventName, handler)
        .then((unlisten) => {
          if (isDisposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch((err: unknown) => {
          logger.warn("serial", `Failed to register ${eventName} listener`, err);
        });
    };

    registerListener<string>("serial-output", (payload) => {
      recordIpcEvent();
      if (payload !== undefined && payload !== null) {
        appendSerialChunk(String(payload));
      }
    });
    registerListener<number[]>("serial-bytes", (payload) => {
      recordIpcEvent();
      if (Array.isArray(payload) && payload.length > 0) {
        for (let i = 0; i < payload.length; i++) {
          const b = payload[i];
          if (b !== undefined) incomingRawBytes.push(b);
        }
        if (incomingRawBytes.length > 65536) {
          incomingRawBytes = incomingRawBytes.slice(incomingRawBytes.length - 32768);
        }
        scheduleFlush();
      }
    });
    registerListener<{ port: string; baud_rate: number }>("serial-paused", (payload) => {
      if (options.selectedPort()?.port_name === payload.port) {
        plotterAccumulator.reset();
        options.onPaused(payload.port, payload.baud_rate);
      }
    });
    registerListener<{ port: string; baud_rate: number; error?: string }>(
      "serial-resumed",
      (payload) => {
        if (options.selectedPort()?.port_name === payload.port) {
          options.onResumed(payload.port, payload.baud_rate, payload.error);
        }
      }
    );
    registerListener<string>("serial-disconnected", () => {
      plotterAccumulator.reset();
      options.onDisconnected();
    });
    registerListener<{ port: string; new_owner?: string; reason?: string }>(
      "port-taken-over",
      (payload) => {
        if (options.selectedPort()?.port_name === payload.port) {
          options.onPortTakenOver(payload.port);
        }
      }
    );
  };

  onCleanup(() => {
    isDisposed = true;
    while (unlisteners.length > 0) {
      unlisteners.pop()?.();
    }
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (batchFlushTimer !== null) {
      clearTimeout(batchFlushTimer);
      batchFlushTimer = null;
    }
  });

  return {
    logBuffer,
    logVersion,
    getLogsSnapshot,
    getLogsText,
    rawSerialBytes,
    plotterFrames,
    addLog,
    addLogs,
    enqueueLogs,
    handleClearLogs,
    handleClearPlotter,
    resetPlotterAccumulator,
    registerSerialListeners,
  };
}
