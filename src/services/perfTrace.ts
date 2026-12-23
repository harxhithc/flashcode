// SPDX-License-Identifier: Apache-2.0
/**
 * Opt-in, zero-overhead-when-disabled frontend stage marks and counters.
 * Enabled via `localStorage.getItem("flashcode_perf_trace") === "1"` or
 * `globalThis.__FLASHCODE_PERF__ === true`. Node-22 erasable TypeScript.
 */

export interface PerfTraceSnapshot {
  marks: Record<string, number>;
  durationsMs: Record<string, number>;
  ipcEvents: number;
  addLogCalls: number;
  addLogTotalMs: number;
  logBufferSize: number;
  arrayCopiesEst: number;
  rAFScrollWrites: number;
}

const STORAGE_KEY = "flashcode_perf_trace";

function detectInitialEnabled(): boolean {
  try {
    const g = globalThis as Record<string, unknown>;
    if (g["__FLASHCODE_PERF__"] === true) {
      return true;
    }
    if (typeof localStorage !== "undefined" && localStorage !== null) {
      return localStorage.getItem(STORAGE_KEY) === "1";
    }
  } catch {
    // Restricted storage or non-browser runtime
  }
  return false;
}

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

let enabled = detectInitialEnabled();
let marks: Record<string, number> = {};
let durationsMs: Record<string, number> = {};
let ipcEvents = 0;
let addLogCalls = 0;
let addLogTotalMs = 0;
let logBufferSize = 0;
let arrayCopiesEst = 0;
let rAFScrollWrites = 0;

function attachGlobalHandle(): void {
  try {
    const g = globalThis as Record<string, unknown>;
    g["__FLASHCODE_PERF_TRACE__"] = {
      snapshot: getPerfSnapshot,
      reset: resetPerfTrace,
      setEnabled: setPerfTraceEnabled,
    };
  } catch {
    // Read-only global
  }
}

if (enabled) {
  attachGlobalHandle();
}

export function isPerfTraceEnabled(): boolean {
  return enabled;
}

export function setPerfTraceEnabled(next: boolean): void {
  enabled = next;
  if (next) {
    attachGlobalHandle();
  }
}

export function markPerf(name: string): void {
  if (!enabled) return;
  const t = nowMs();
  marks[name] = t;
  try {
    if (typeof performance !== "undefined" && typeof performance.mark === "function") {
      performance.mark(`fc:${name}`);
    }
  } catch {
    // Ignore mark errors in limited runtimes
  }
}

export function startPerfTimer(): number {
  return enabled ? nowMs() : 0;
}

export function endPerfTimer(name: string, startMs: number): void {
  if (!enabled || startMs === 0) return;
  durationsMs[name] = Math.round((nowMs() - startMs) * 1000) / 1000;
}

export function recordIpcEvent(): void {
  if (!enabled) return;
  ipcEvents += 1;
}

export function recordAddLog(durationMs: number, bufferSize: number, copiedEntries: number): void {
  if (!enabled) return;
  addLogCalls += 1;
  addLogTotalMs += durationMs;
  logBufferSize = bufferSize;
  arrayCopiesEst += copiedEntries;
}

export function recordRafScrollWrite(): void {
  if (!enabled) return;
  rAFScrollWrites += 1;
}

export function getPerfSnapshot(): PerfTraceSnapshot {
  return {
    marks: { ...marks },
    durationsMs: { ...durationsMs },
    ipcEvents,
    addLogCalls,
    addLogTotalMs: Math.round(addLogTotalMs * 1000) / 1000,
    logBufferSize,
    arrayCopiesEst,
    rAFScrollWrites,
  };
}

export function resetPerfTrace(): void {
  marks = {};
  durationsMs = {};
  ipcEvents = 0;
  addLogCalls = 0;
  addLogTotalMs = 0;
  logBufferSize = 0;
  arrayCopiesEst = 0;
  rAFScrollWrites = 0;
}
