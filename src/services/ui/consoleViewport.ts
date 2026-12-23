import type { IndexedLogs } from "./logBuffer.ts";

export const CONSOLE_LINE_HEIGHT = 22;
export const CONSOLE_DEFAULT_OVERSCAN = 10;
export const CONSOLE_MIN_PANEL_HEIGHT = 120;
export const CONSOLE_BOTTOM_STICK_THRESHOLD = 24;

export interface ConsoleViewportRange {
  startIndex: number;
  endIndex: number;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  totalHeight: number;
}

/**
 * Computes the visible line slice and spacer heights for the virtualized console list.
 */
export function computeConsoleViewport(
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  lineHeight = CONSOLE_LINE_HEIGHT,
  overscan = CONSOLE_DEFAULT_OVERSCAN
): ConsoleViewportRange {
  const safeTotal = Math.max(0, Math.floor(totalCount));
  const safeLineHeight = lineHeight > 0 ? lineHeight : CONSOLE_LINE_HEIGHT;
  const safeScrollTop = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeViewport = Math.max(0, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const safeOverscan = Math.max(0, Math.floor(overscan));

  if (safeTotal === 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0,
    };
  }

  const rawStart = Math.floor(safeScrollTop / safeLineHeight) - safeOverscan;
  const startIndex = Math.min(safeTotal, Math.max(0, rawStart));
  const rawEnd = Math.ceil((safeScrollTop + safeViewport) / safeLineHeight) + safeOverscan;
  const endIndex = Math.min(safeTotal, Math.max(startIndex, rawEnd));

  return {
    startIndex,
    endIndex,
    topSpacerHeight: startIndex * safeLineHeight,
    bottomSpacerHeight: Math.max(0, (safeTotal - endIndex) * safeLineHeight),
    totalHeight: safeTotal * safeLineHeight,
  };
}

/**
 * Slices the active log array or indexed ring buffer into visible items for the viewport range.
 */
export function sliceVisibleLogs(
  logs: readonly string[] | IndexedLogs,
  range: Pick<ConsoleViewportRange, "startIndex" | "endIndex">
): Array<{ index: number; line: string }> {
  const items: Array<{ index: number; line: string }> = [];
  const start = Math.max(0, range.startIndex);
  const end = Math.min(logs.length, range.endIndex);
  if (Array.isArray(logs)) {
    for (let i = start; i < end; i++) {
      const entry = logs[i];
      if (entry !== undefined) {
        items.push({ index: i, line: entry });
      }
    }
  } else {
    const indexed = logs as IndexedLogs;
    for (let i = start; i < end; i++) {
      const entry = indexed.at(i);
      if (entry !== undefined) {
        items.push({ index: i, line: entry });
      }
    }
  }
  return items;
}

/**
 * Clamps the resizable console panel height between the minimum and window-derived maximum.
 */
export function clampConsolePanelHeight(
  nextHeight: number,
  windowHeight: number,
  minHeight = CONSOLE_MIN_PANEL_HEIGHT,
  headerReserve = 100
): number {
  const maxHeight = Math.max(minHeight, windowHeight - headerReserve);
  if (!Number.isFinite(nextHeight)) return minHeight;
  return Math.min(Math.max(minHeight, nextHeight), maxHeight);
}

/**
 * Determines whether user scrolling should pause or resume auto-scroll stickiness.
 */
export function nextUserScrolledUpState(input: {
  currentlyScrolledUp: boolean;
  isProgrammaticScroll: boolean;
  scrollTop: number;
  prevScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  threshold?: number;
}): boolean {
  if (input.isProgrammaticScroll) {
    return input.currentlyScrolledUp;
  }
  const threshold = input.threshold ?? CONSOLE_BOTTOM_STICK_THRESHOLD;
  const distanceFromBottom = input.scrollHeight - input.scrollTop - input.clientHeight;
  if (distanceFromBottom <= threshold) {
    return false;
  }
  if (input.scrollTop < input.prevScrollTop) {
    return true;
  }
  return input.currentlyScrolledUp;
}
