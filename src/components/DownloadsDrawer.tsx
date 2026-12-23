import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { ChevronDown, ChevronRight, Download, Pause, Play, RefreshCw, Trash2, X } from "lucide-solid";
import { LeftDrawerShell } from "./ui/LeftDrawerShell";
import {
  type DownloadItem,
  deleteDownload,
  formatBytes,
  listDownloads,
  partitionDownloads,
  pauseDownload,
  resumeDownload,
} from "../services/downloads.ts";
import { listenEvent } from "../services/ipc.ts";
import { getErrorMessage, isTauri } from "../services/utils.ts";

export interface DownloadsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onCountChange?: (count: number) => void;
}

const STATUS_LABELS: Record<DownloadItem["status"], string> = {
  downloading: "Downloading",
  queued: "Queued",
  paused: "Paused",
  failed: "Failed",
  cached: "Cached",
};

export const DownloadsDrawer: Component<DownloadsDrawerProps> = (props) => {
  const [items, setItems] = createSignal<DownloadItem[]>([]);
  const [totalStagedBytes, setTotalStagedBytes] = createSignal(0);
  const [isLoading, setIsLoading] = createSignal(false);
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [showCached, setShowCached] = createSignal(false);

  const grouped = createMemo(() => partitionDownloads(items()));
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const unlisteners: Array<() => void> = [];

  const refresh = async () => {
    setIsLoading(true);
    try {
      const snap = await listDownloads();
      if (disposed) return;
      setItems(snap.items);
      setTotalStagedBytes(snap.totalStagedBytes);
      props.onCountChange?.(partitionDownloads(snap.items).actionable.length);
    } catch (err) {
      if (!disposed) setError(getErrorMessage(err));
    } finally {
      if (!disposed) setIsLoading(false);
    }
  };

  const scheduleRefresh = () => {
    if (refreshTimer || disposed) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void refresh();
    }, 250);
  };

  onMount(() => {
    void refresh();
    if (!isTauri()) return;
    for (const eventName of ["downloads-updated", "core-install-progress"]) {
      void listenEvent(eventName, () => {
        if (props.isOpen) scheduleRefresh();
      }).then((unlisten) => {
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      });
    }
  });

  createEffect(() => {
    if (props.isOpen) void refresh();
  });

  onCleanup(() => {
    disposed = true;
    if (refreshTimer) clearTimeout(refreshTimer);
    while (unlisteners.length > 0) unlisteners.pop()?.();
  });

  const runAction = async (id: string, action: () => Promise<void>) => {
    setBusyId(id);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const statusMeta = (item: DownloadItem) => {
    const parts = [item.kind === "core" ? "Core" : "Library", STATUS_LABELS[item.status]];
    if (item.status === "downloading" && item.progressPct > 0) {
      parts.push(`${item.progressPct}%`);
    }
    if (item.bytesOnDisk > 0) {
      parts.push(formatBytes(item.bytesOnDisk));
    }
    return parts.join(" · ");
  };

  return (
    <LeftDrawerShell
      isOpen={props.isOpen}
      title="Downloads"
      icon={<Download size={14} class="text-accent-text shrink-0" />}
      onClose={props.onClose}
      headerActions={
        <button
          type="button"
          onClick={() => void refresh()}
          title="Refresh Downloads"
          class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
        >
          <RefreshCw size={13} class={isLoading() ? "animate-spin text-accent-text" : ""} />
        </button>
      }
    >
      <Show when={error()}>
        <div class="px-3 py-1.5 border-b border-border-subtle bg-bg-elevated text-[11px] text-danger-text flex items-center justify-between gap-2 shrink-0">
          <span class="truncate" title={error()!}>{error()}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            class="text-text-muted hover:text-text-primary cursor-pointer shrink-0"
            aria-label="Dismiss error"
          >
            <X size={12} />
          </button>
        </div>
      </Show>

      <div class="flex-1 overflow-y-auto overscroll-contain p-2 space-y-3 bg-bg-surface text-xs">
        <div class="space-y-1">
          <Show
            when={grouped().actionable.length > 0}
            fallback={
              <div class="px-2 py-6 text-center text-[11px] text-text-muted">
                No active or paused downloads.
              </div>
            }
          >
            <For each={grouped().actionable}>
              {(item) => {
                const isBusy = () => busyId() === item.id;
                const canPause = () => item.status === "downloading" || item.status === "queued";
                const canResume = () => item.status === "paused" || item.status === "failed";

                return (
                  <div class="px-2.5 py-2 rounded-md border border-border-subtle bg-bg-canvas/50 hover:bg-bg-elevated transition-colors space-y-1.5">
                    <div class="flex items-start justify-between gap-2">
                      <div class="min-w-0">
                        <div class="flex items-baseline gap-1.5 min-w-0">
                          <span class="text-xs font-medium text-text-primary truncate" title={item.target}>
                            {item.target}
                          </span>
                          <Show when={item.version}>
                            <span class="text-[10px] font-mono text-text-muted shrink-0">
                              {item.version}
                            </span>
                          </Show>
                        </div>
                        <div class="text-[10px] text-text-muted truncate" title={item.message}>
                          {statusMeta(item)}
                        </div>
                      </div>

                      <div class="flex items-center gap-0.5 shrink-0">
                        <Show when={canPause()}>
                          <button
                            type="button"
                            disabled={isBusy()}
                            onClick={() => void runAction(item.id, () => pauseDownload(item.id))}
                            title="Pause download"
                            aria-label={`Pause ${item.target}`}
                            class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <Pause size={12} />
                          </button>
                        </Show>
                        <Show when={canResume()}>
                          <button
                            type="button"
                            disabled={isBusy()}
                            onClick={() => void runAction(item.id, () => resumeDownload(item.id))}
                            title="Resume download"
                            aria-label={`Resume ${item.target}`}
                            class="p-1 rounded text-accent-text hover:bg-bg-hover disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <Play size={12} />
                          </button>
                        </Show>
                        <button
                          type="button"
                          disabled={isBusy()}
                          onClick={() => void runAction(item.id, () => deleteDownload(item.id))}
                          title="Delete download and partial files"
                          aria-label={`Delete ${item.target}`}
                          class="p-1 rounded text-text-muted hover:text-danger-text hover:bg-bg-hover disabled:opacity-40 transition-colors cursor-pointer"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    <Show when={item.status === "downloading" || (item.status === "paused" && item.progressPct > 0)}>
                      <div class="h-1 w-full rounded-full bg-bg-surface overflow-hidden">
                        <div
                          class={`h-full rounded-full transition-all duration-200 ${
                            item.status === "paused" ? "bg-text-muted/60" : "bg-accent"
                          }`}
                          style={{ width: `${Math.min(100, Math.max(2, item.progressPct))}%` }}
                        />
                      </div>
                    </Show>

                    <Show when={item.status === "failed" && item.error}>
                      <div class="text-[10px] text-danger-text truncate" title={item.error!}>
                        {item.error}
                      </div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </Show>
        </div>

        <div class="pt-2 border-t border-border-subtle">
          <button
            type="button"
            onClick={() => setShowCached((prev) => !prev)}
            class="w-full px-2 py-1 text-[10px] uppercase tracking-wider text-text-muted font-semibold flex items-center justify-between cursor-pointer hover:text-text-primary"
          >
            <span class="flex items-center gap-1">
              <Show when={!showCached()} fallback={<ChevronDown size={11} />}>
                <ChevronRight size={11} />
              </Show>
              <span>Cached Archives ({grouped().cached.length})</span>
            </span>
            <Show when={totalStagedBytes() > 0}>
              <span class="text-[9px] font-mono lowercase text-text-muted">
                {formatBytes(totalStagedBytes())}
              </span>
            </Show>
          </button>

          <Show when={showCached()}>
            <div class="mt-1 space-y-0.5">
              <Show
                when={grouped().cached.length > 0}
                fallback={
                  <div class="px-2.5 py-2 text-[11px] text-text-muted text-center">
                    No cached archives.
                  </div>
                }
              >
                <For each={grouped().cached}>
                  {(item) => (
                    <div class="group flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-bg-elevated transition-colors">
                      <div class="min-w-0">
                        <div class="text-[11px] font-mono text-text-secondary truncate" title={item.target}>
                          {item.target}
                        </div>
                        <div class="text-[10px] text-text-muted">
                          {item.status === "paused" ? "Partial" : "Cached"} · {formatBytes(item.bytesOnDisk)}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyId() === item.id}
                        onClick={() => void runAction(item.id, () => deleteDownload(item.id))}
                        title="Delete cached archive"
                        aria-label={`Delete ${item.target}`}
                        class="p-1 rounded text-text-muted hover:text-danger-text hover:bg-bg-hover disabled:opacity-40 transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </div>
      </div>
    </LeftDrawerShell>
  );
};
