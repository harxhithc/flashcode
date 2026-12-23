import { createSignal } from "solid-js";
import { SETTINGS_KEYS, getBooleanSetting, setBooleanSetting } from "./settingsStore.ts";

export const DEFAULT_AUTO_SAVE_DELAY_MS = 800;

const [autoSaveEnabled, setAutoSaveEnabledSignal] = createSignal<boolean>(
  getBooleanSetting(SETTINGS_KEYS.AUTO_SAVE_ENABLED, false)
);

export function useAutoSave() {
  return autoSaveEnabled;
}

export function isAutoSaveEnabled(): boolean {
  return autoSaveEnabled();
}

export function setAutoSaveEnabled(enabled: boolean): void {
  setAutoSaveEnabledSignal(enabled);
  setBooleanSetting(SETTINGS_KEYS.AUTO_SAVE_ENABLED, enabled);
}

/**
 * Coordinates debounced, race-safe auto-saves for disk-backed files.
 * Tracks a monotonic revision counter per file ID so concurrent edits
 * made while an async write is in flight are never falsely marked clean.
 */
export class AutoSaveCoordinator {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private revisions = new Map<string, number>();
  private delayMs: number;

  constructor(delayMs = DEFAULT_AUTO_SAVE_DELAY_MS) {
    this.delayMs = Math.max(150, delayMs);
  }

  bumpRevision(fileId: string): number {
    const next = (this.revisions.get(fileId) ?? 0) + 1;
    this.revisions.set(fileId, next);
    return next;
  }

  getRevision(fileId: string): number {
    return this.revisions.get(fileId) ?? 0;
  }

  schedule(fileId: string, filePath: string, onFlush: (expectedRev: number) => void): void {
    this.cancel(fileId);
    if (!filePath.trim()) return;
    const rev = this.bumpRevision(fileId);
    const timer = setTimeout(() => {
      this.timers.delete(fileId);
      onFlush(rev);
    }, this.delayMs);
    this.timers.set(fileId, timer);
  }

  cancel(fileId: string): void {
    const existing = this.timers.get(fileId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.timers.delete(fileId);
    }
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}
