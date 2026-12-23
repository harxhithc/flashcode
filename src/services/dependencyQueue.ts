// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { getErrorMessage } from "./errors.ts";
import type { MissingLibraryInfo, LibraryMutationResult } from "./libraries.ts";

export interface RetryEntry {
  count: number;
  lastTriedAt: number;
}

export interface AutoInstallProgress {
  library: string;
  index: number;
  total: number;
}

export const AUTO_INSTALL_COOLDOWN_MS = 30_000;
export const AUTO_INSTALL_MAX_RETRIES = 2;

/**
 * Tracks per-library auto-install attempts with cooldown + retry cap so transient
 * network blips don't permanently lock out auto-install for the whole session.
 */
export class DependencyRetryTracker {
  private readonly entries = new Map<string, RetryEntry>();
  private sketchKey = "";

  resetIfSketchChanged(nextSketchKey: string): void {
    if (nextSketchKey !== this.sketchKey) {
      this.entries.clear();
      this.sketchKey = nextSketchKey;
    }
  }

  canAttemptAutoInstall(libName: string, now = Date.now()): boolean {
    const entry = this.entries.get(libName.toLowerCase());
    if (!entry) return true;
    if (entry.count >= AUTO_INSTALL_MAX_RETRIES) return false;
    return now - entry.lastTriedAt >= AUTO_INSTALL_COOLDOWN_MS;
  }

  recordFailure(libName: string, now = Date.now()): void {
    const key = libName.toLowerCase();
    const prev = this.entries.get(key);
    this.entries.set(key, {
      count: (prev?.count ?? 0) + 1,
      lastTriedAt: now,
    });
  }

  clearSuccess(libName: string): void {
    this.entries.delete(libName.toLowerCase());
  }

  clearAll(): void {
    this.entries.clear();
  }
}

/**
 * Deduplicates missing libraries by normalized `suggested_library` name,
 * preserving first-seen order and optionally filtering to auto-installable items.
 */
export function selectInstallCandidates(
  missing: MissingLibraryInfo[],
  onlyAutoInstallable: boolean
): MissingLibraryInfo[] {
  const seen = new Set<string>();
  const out: MissingLibraryInfo[] = [];
  for (const item of missing) {
    if (onlyAutoInstallable && item.auto_installable === false) continue;
    const key = item.suggested_library.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export interface BatchInstallHooks {
  install: (libName: string) => Promise<LibraryMutationResult>;
  onProgress?: (progress: AutoInstallProgress | null) => void;
  onItemStart?: (item: MissingLibraryInfo, index: number, total: number) => void;
  onItemSuccess?: (installedName: string, requestedName: string, item: MissingLibraryInfo) => void;
  onItemError?: (item: MissingLibraryInfo, errMsg: string) => void;
}

/**
 * Installs a batch of missing libraries sequentially with single-item progress reporting.
 * Returns the number of libraries successfully installed.
 */
export async function runLibraryInstallBatch(
  items: MissingLibraryInfo[],
  tracker: DependencyRetryTracker,
  hooks: BatchInstallHooks,
  nowFn: () => number = () => Date.now()
): Promise<number> {
  if (items.length === 0) return 0;

  let installedCount = 0;
  try {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      const libName = item.suggested_library;
      hooks.onProgress?.({ library: libName, index: i + 1, total: items.length });
      hooks.onItemStart?.(item, i + 1, items.length);

      try {
        const res = await hooks.install(libName);
        if (res.success) {
          installedCount++;
          const installedName = res.target || libName;
          tracker.clearSuccess(libName);
          tracker.clearSuccess(installedName);
          hooks.onItemSuccess?.(installedName, libName, item);
        } else {
          tracker.recordFailure(libName, nowFn());
          hooks.onItemError?.(item, res.stderr || "Installation failed");
        }
      } catch (err: unknown) {
        tracker.recordFailure(libName, nowFn());
        hooks.onItemError?.(item, getErrorMessage(err));
      }
    }
  } finally {
    hooks.onProgress?.(null);
  }
  return installedCount;
}
