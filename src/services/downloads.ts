import { invokeCommand } from "./ipc.ts";
import { isTauri } from "./utils.ts";

export interface DownloadItem {
  id: string;
  kind: "core" | "library" | "staged";
  target: string;
  version?: string | null;
  source?: string | null;
  status: "downloading" | "queued" | "paused" | "failed" | "cached";
  progressPct: number;
  message: string;
  error?: string | null;
  bytesOnDisk: number;
  resumable: boolean;
}

export interface DownloadsSnapshot {
  items: DownloadItem[];
  totalStagedBytes: number;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return unitIdx === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unitIdx]}`;
}

export function partitionDownloads(items: readonly DownloadItem[]): {
  actionable: DownloadItem[];
  cached: DownloadItem[];
} {
  const actionable: DownloadItem[] = [];
  const cached: DownloadItem[] = [];
  for (const item of items) {
    if (item.kind === "staged") cached.push(item);
    else actionable.push(item);
  }
  return { actionable, cached };
}

export function countActionableDownloads(items: readonly DownloadItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.kind !== "staged") count += 1;
  }
  return count;
}

export async function listDownloads(): Promise<DownloadsSnapshot> {
  if (!isTauri()) return { items: [], totalStagedBytes: 0 };
  return await invokeCommand<DownloadsSnapshot>("list_downloads");
}

export async function pauseDownload(id: string): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("pause_download", { id });
}

export async function resumeDownload(id: string): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("resume_download", { id });
}

export async function deleteDownload(id: string): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("delete_download", { id });
}
