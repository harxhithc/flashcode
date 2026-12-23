// SPDX-License-Identifier: Apache-2.0
/**
 * Bounded O(1) circular log buffer for high-volume compile and serial streams.
 * Node-22 erasable TypeScript with zero DOM or Solid dependencies.
 */

export interface IndexedLogs {
  readonly length: number;
  at(index: number): string | undefined;
}

export const DEFAULT_MAX_LOGS = 10000;

export class LogRingBuffer implements IndexedLogs {
  private readonly maxCapacity: number;
  private buffer: string[] = [];
  private start = 0;

  constructor(capacity = DEFAULT_MAX_LOGS) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`LogRingBuffer capacity must be a positive integer, got ${capacity}`);
    }
    this.maxCapacity = capacity;
  }

  get capacity(): number {
    return this.maxCapacity;
  }

  get length(): number {
    return this.buffer.length;
  }

  push(line: string): void {
    if (this.buffer.length < this.maxCapacity) {
      this.buffer.push(line);
      return;
    }
    this.buffer[this.start] = line;
    this.start = (this.start + 1) % this.maxCapacity;
  }

  pushMany(lines: readonly string[]): void {
    if (lines.length === 0) return;
    const offset = Math.max(0, lines.length - this.maxCapacity);
    for (let i = offset; i < lines.length; i++) {
      const line = lines[i];
      if (line !== undefined) {
        this.push(line);
      }
    }
  }

  replaceLast(line: string): void {
    const len = this.buffer.length;
    if (len === 0) {
      this.push(line);
      return;
    }
    const lastIdx = len < this.maxCapacity ? len - 1 : (this.start + len - 1) % this.maxCapacity;
    this.buffer[lastIdx] = line;
  }

  at(index: number): string | undefined {
    const len = this.buffer.length;
    if (index < 0 || index >= len) return undefined;
    const slot = len < this.maxCapacity ? index : (this.start + index) % this.maxCapacity;
    return this.buffer[slot];
  }

  sliceRange(startIndex: number, endIndex: number): string[] {
    const len = this.buffer.length;
    const s = Math.max(0, startIndex);
    const e = Math.min(len, endIndex);
    if (s >= e) return [];
    const out: string[] = [];
    for (let i = s; i < e; i++) {
      const entry = this.at(i);
      if (entry !== undefined) {
        out.push(entry);
      }
    }
    return out;
  }

  toArray(): string[] {
    return this.sliceRange(0, this.buffer.length);
  }

  clear(): void {
    this.buffer = [];
    this.start = 0;
  }
}

export function sliceLogRange(
  logs: readonly string[] | IndexedLogs,
  startIndex: number,
  endIndex: number
): string[] {
  const s = Math.max(0, startIndex);
  const e = Math.min(logs.length, endIndex);
  if (s >= e) return [];
  if (Array.isArray(logs)) {
    return logs.slice(s, e);
  }
  const indexed = logs as IndexedLogs;
  const out: string[] = [];
  for (let i = s; i < e; i++) {
    const entry = indexed.at(i);
    if (entry !== undefined) {
      out.push(entry);
    }
  }
  return out;
}
