import { stripAnsi } from "../ansi.ts";
import type { IndexedLogs } from "./logBuffer.ts";

export interface MatchSegment {
  text: string;
  isMatch: boolean;
}

/**
 * Splits text into alternating non-matching and matching segments (case-insensitive).
 */
export function splitByMatch(text: string, query: string): MatchSegment[] {
  if (!query) return [{ text, isMatch: false }];
  const q = query.toLowerCase();
  const lower = text.toLowerCase();
  const parts: MatchSegment[] = [];
  let lastIndex = 0;
  let idx = lower.indexOf(q, lastIndex);

  while (idx !== -1) {
    if (idx > lastIndex) {
      parts.push({ text: text.slice(lastIndex, idx), isMatch: false });
    }
    parts.push({ text: text.slice(idx, idx + q.length), isMatch: true });
    lastIndex = idx + q.length;
    idx = lower.indexOf(q, lastIndex);
  }

  if (lastIndex < text.length) {
    parts.push({ text: text.slice(lastIndex), isMatch: false });
  }

  return parts.length > 0 ? parts : [{ text, isMatch: false }];
}

/**
 * Filters log lines when filter mode is enabled and query is non-empty (ANSI-stripped).
 */
export function filterConsoleLogs(
  logs: readonly string[] | IndexedLogs,
  query: string,
  filterMode: boolean
): readonly string[] | IndexedLogs {
  const q = query.trim().toLowerCase();
  if (!q || !filterMode) return logs;
  if (Array.isArray(logs)) {
    return logs.filter((line) => stripAnsi(line).toLowerCase().includes(q));
  }
  const indexed = logs as IndexedLogs;
  const out: string[] = [];
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed.at(i);
    if (entry !== undefined && stripAnsi(entry).toLowerCase().includes(q)) {
      out.push(entry);
    }
  }
  return out;
}

/**
 * Counts lines matching the trimmed query (case-insensitive, ANSI-stripped).
 */
export function countConsoleMatches(
  logs: readonly string[] | IndexedLogs,
  query: string
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  let count = 0;
  if (Array.isArray(logs)) {
    for (let i = 0; i < logs.length; i++) {
      const entry = logs[i];
      if (entry && stripAnsi(entry).toLowerCase().includes(q)) {
        count++;
      }
    }
    return count;
  }
  const indexed = logs as IndexedLogs;
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed.at(i);
    if (entry && stripAnsi(entry).toLowerCase().includes(q)) {
      count++;
    }
  }
  return count;
}

const MAX_COLOR_CACHE_SIZE = 2000;
const lineColorCache = new Map<string, string>();

export function clearConsoleLineColorCache(): void {
  lineColorCache.clear();
}

/**
 * Maps a console log line prefix/severity to its Tailwind color class with bounded memoization.
 */
export function getConsoleLineColor(line: string): string {
  const cacheKey = line.length > 120 ? line.slice(0, 120) : line;
  const cached = lineColorCache.get(cacheKey);
  if (cached) return cached;

  const lower = cacheKey.toLowerCase();
  let color = "text-text-muted";

  if (
    lower.includes("error:") ||
    lower.includes("[upload failed]") ||
    lower.includes("[upload error]") ||
    lower.includes("[permission error]") ||
    lower.includes("fatal error") ||
    lower.includes("failed uploading")
  ) {
    color = "text-[#F87171] font-semibold";
  } else if (
    lower.includes("warning:") ||
    lower.includes("[esp32 bootloader guide]") ||
    lower.includes("[nano bootloader guide]") ||
    lower.includes("connecting........")
  ) {
    color = "text-[#FBBF24]";
  } else if (
    cacheKey.includes("[Success]") ||
    lower.includes("completed in") ||
    lower.includes("successfully") ||
    lower.includes("cache hit") ||
    lower.includes("hash of data verified") ||
    lower.includes("hard resetting via rts")
  ) {
    color = "text-[#34D399]";
  } else if (
    lower.includes("writing at 0x") ||
    lower.includes("compressed ") ||
    lower.includes("flash will be erased")
  ) {
    color = "text-[#22D3EE]";
  } else if (
    cacheKey.startsWith("[FlashCode") ||
    cacheKey.startsWith("[Compiler]") ||
    cacheKey.startsWith("[Uploader]") ||
    cacheKey.startsWith("[ccache]") ||
    cacheKey.startsWith("[Port]") ||
    cacheKey.startsWith("[Hardware]")
  ) {
    color = "text-accent-text";
  } else if (cacheKey.startsWith("[Serial")) {
    color = "text-[#38F9D7]";
  } else if (cacheKey.startsWith("[TX]")) {
    color = "text-[#38BDF8] font-medium";
  } else if (
    cacheKey.startsWith("Chip is") ||
    cacheKey.startsWith("Features:") ||
    cacheKey.startsWith("MAC:")
  ) {
    color = "text-text-secondary";
  }

  if (lineColorCache.size >= MAX_COLOR_CACHE_SIZE) {
    const oldestKey = lineColorCache.keys().next().value;
    if (oldestKey !== undefined) {
      lineColorCache.delete(oldestKey);
    }
  }
  lineColorCache.set(cacheKey, color);
  return color;
}
