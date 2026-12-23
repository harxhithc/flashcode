import { Component, createSignal, createMemo, createEffect, onMount, onCleanup, For, Show } from "solid-js";
import { Pause, Play, Lock, Unlock, Download, Camera, Trash2 } from "lucide-solid";
import { triggerBrowserDownload } from "../services/fs";
import type { PlotterFrame } from "../services/serialPlotterParser";
import { useTheme } from "../services/theme";
import { SelectMenu } from "./ui/SelectMenu";
import {
  type NiceScale,
  type PlotLayout,
  computeNiceScale,
  drawPlotCanvas,
  formatDisplayValue,
  formatFrameTime,
  getChannelColor,
  renderPlotSnapshotCanvas,
} from "./serialPlotterRenderer";

export interface SerialPlotterProps {
  frames: PlotterFrame[];
  onClear?: (() => void) | undefined;
}

const WINDOW_OPTIONS = [60, 120, 300, 600] as const;
const PLOT_ICON_BTN_CLASS =
  "h-6 w-6 flex items-center justify-center rounded border bg-bg-elevated hover:bg-bg-hover border-border-subtle text-text-muted transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed";

export const SerialPlotter: Component<SerialPlotterProps> = (props) => {
  let canvasRef: HTMLCanvasElement | undefined;
  let viewportRef: HTMLDivElement | undefined;
  let rafId: number | null = null;
  let resizeObserver: ResizeObserver | null = null;

  const [isPaused, setIsPaused] = createSignal(false);
  const [pausedSnapshot, setPausedSnapshot] = createSignal<PlotterFrame[]>([]);
  const [windowSize, setWindowSize] = createSignal<number>(120);
  const [hiddenChannels, setHiddenChannels] = createSignal<Set<string>>(new Set());
  const [lockedScale, setLockedScale] = createSignal<{ min: number; max: number } | null>(null);
  const [hoverIdx, setHoverIdx] = createSignal<number | null>(null);
  const [viewportDims, setViewportDims] = createSignal({ width: 0, height: 0 });

  const activeSourceFrames = createMemo(() =>
    isPaused() ? pausedSnapshot() : props.frames
  );

  const visibleFrames = createMemo(() => {
    const src = activeSourceFrames();
    const limit = windowSize();
    return src.length > limit ? src.slice(src.length - limit) : src;
  });

  // Preserve channel order of first appearance across visible frames
  const channels = createMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const frames = visibleFrames();
    for (let i = 0; i < frames.length; i++) {
      const vals = frames[i]?.values;
      if (!vals) continue;
      for (const name in vals) {
        if (!seen.has(name)) {
          seen.add(name);
          ordered.push(name);
        }
      }
    }
    return ordered;
  });

  const latestChannelValues = createMemo(() => {
    const out: Record<string, number> = {};
    const frames = visibleFrames();
    const expectedCount = channels().length;
    let found = 0;
    for (let i = frames.length - 1; i >= 0; i--) {
      const vals = frames[i]?.values;
      if (!vals) continue;
      for (const key in vals) {
        const num = vals[key];
        if (out[key] === undefined && num !== undefined) {
          out[key] = num;
          found++;
        }
      }
      if (expectedCount > 0 && found >= expectedCount) break;
    }
    return out;
  });

  const visibleChannels = createMemo(() => {
    const hidden = hiddenChannels();
    return channels().filter((c) => !hidden.has(c));
  });

  const computedScale = createMemo<NiceScale>(() => {
    const locked = lockedScale();
    if (locked) {
      return computeNiceScale(locked.min, locked.max);
    }

    const frames = visibleFrames();
    const vis = visibleChannels();
    let min = Infinity;
    let max = -Infinity;

    for (let i = 0; i < frames.length; i++) {
      const vals = frames[i]?.values;
      if (!vals) continue;
      for (let c = 0; c < vis.length; c++) {
        const chanName = vis[c];
        if (!chanName) continue;
        const v = vals[chanName];
        if (v !== undefined && Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
    }

    return computeNiceScale(min, max);
  });

  const togglePause = () => {
    if (!isPaused()) {
      setPausedSnapshot([...props.frames]);
      setIsPaused(true);
    } else {
      setIsPaused(false);
      setPausedSnapshot([]);
    }
  };

  const toggleChannel = (name: string) => {
    setHiddenChannels((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const soloChannel = (name: string) => {
    const all = channels();
    const hidden = hiddenChannels();
    const isAlreadySolo =
      !hidden.has(name) && all.every((c) => c === name || hidden.has(c));

    if (isAlreadySolo) {
      setHiddenChannels(new Set<string>());
    } else {
      setHiddenChannels(new Set<string>(all.filter((c) => c !== name)));
    }
  };

  const toggleLockScale = () => {
    if (lockedScale()) {
      setLockedScale(null);
    } else {
      const s = computedScale();
      setLockedScale({ min: s.min, max: s.max });
    }
  };

  const handleClearPlot = () => {
    setIsPaused(false);
    setPausedSnapshot([]);
    setLockedScale(null);
    setHiddenChannels(new Set<string>());
    setHoverIdx(null);
    props.onClear?.();
  };

  const handleExportCsv = () => {
    const frames = activeSourceFrames();
    const cols = channels();
    if (frames.length === 0 || cols.length === 0) return;

    const header = ["seq", "timestamp", ...cols].join(",");
    const rows = frames.map((f) => {
      const vals = cols.map((c) => {
        const v = f.values[c];
        return v !== undefined && Number.isFinite(v) ? String(v) : "";
      });
      return [f.seq, new Date(f.ts).toISOString(), ...vals].join(",");
    });

    const csv = [header, ...rows].join("\n");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    triggerBrowserDownload(
      `flashcode-plotter-${stamp}.csv`,
      new Blob([csv], { type: "text/csv;charset=utf-8" })
    );
  };

  const handleExportPng = () => {
    const snap = renderPlotSnapshotCanvas({
      frames: visibleFrames(),
      allChans: channels(),
      visChans: visibleChannels(),
      latestValues: latestChannelValues(),
      scale: computedScale(),
      windowSize: windowSize(),
      theme: resolvedTheme(),
    });
    if (!snap) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    snap.toBlob((blob) => {
      if (blob) {
        triggerBrowserDownload(`flashcode-plotter-${stamp}.png`, blob);
      }
    }, "image/png");
  };

  const { resolvedTheme } = useTheme();
  // Layout geometry stored for pointer hit-testing
  let lastLayout: PlotLayout = { padLeft: 48, padRight: 16, plotW: 10 };

  let lastDrawTs = 0;
  const drawPlot = () => {
    rafId = null;
    if (!canvasRef || !viewportRef) return;
    lastDrawTs = performance.now();
    const layout = drawPlotCanvas({
      canvas: canvasRef,
      width: viewportRef.clientWidth,
      height: viewportRef.clientHeight,
      frames: visibleFrames(),
      allChans: channels(),
      visChans: visibleChannels(),
      scale: computedScale(),
      windowSize: windowSize(),
      hoverIdx: hoverIdx(),
      theme: resolvedTheme(),
    });
    if (layout) {
      lastLayout = layout;
    }
  };

  const requestDraw = () => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame((now) => {
      if (visibleFrames().length > 200 && now - lastDrawTs < 30) {
        rafId = null;
        requestDraw();
        return;
      }
      drawPlot();
    });
  };

  createEffect(() => {
    // Track reactive dependencies so canvas redraws strictly on change
    resolvedTheme();
    visibleFrames();
    visibleChannels();
    computedScale();
    hoverIdx();
    viewportDims();
    requestDraw();
  });

  onMount(() => {
    if (viewportRef && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          setViewportDims({
            width: Math.round(entry.contentRect.width),
            height: Math.round(entry.contentRect.height),
          });
        }
      });
      resizeObserver.observe(viewportRef);
    }
    requestDraw();
  });

  onCleanup(() => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    resizeObserver?.disconnect();
  });

  const handlePointerMove = (e: MouseEvent) => {
    if (!viewportRef) return;
    const frames = visibleFrames();
    if (frames.length === 0) return;

    const rect = viewportRef.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const { padLeft, plotW } = lastLayout;

    const totalSlots = Math.max(windowSize() - 1, frames.length - 1, 1);
    const stepX = plotW / totalSlots;
    const startSlot = Math.max(0, totalSlots - (frames.length - 1));
    const relSlot = Math.round((mouseX - padLeft) / stepX) - startSlot;

    if (relSlot >= 0 && relSlot < frames.length) {
      setHoverIdx(relSlot);
    } else {
      setHoverIdx(null);
    }
  };

  const hoveredFrame = createMemo(() => {
    const idx = hoverIdx();
    const frames = visibleFrames();
    if (idx === null || idx < 0 || idx >= frames.length) return null;
    return frames[idx];
  });

  return (
    <div class="flex-1 w-full h-full flex flex-col bg-bg-deep min-h-0">
      {/* Minimal Legend & Controls Bar */}
      <div class="h-8 px-2.5 bg-bg-surface/90 border-b border-border-subtle flex items-center justify-between gap-2 shrink-0">
        {/* Channel Legend Pills (click to toggle, double-click to solo) */}
        <div class="flex items-center gap-2.5 overflow-x-auto min-w-0 font-mono text-[11px]">
          <Show
            when={channels().length > 0}
            fallback={
              <span class="text-text-muted text-[11px] font-sans">No active channels</span>
            }
          >
            <For each={channels()}>
              {(name, idx) => {
                const color = getChannelColor(idx());
                const isHidden = () => hiddenChannels().has(name);
                const val = () => latestChannelValues()[name];
                return (
                  <button
                    type="button"
                    onClick={() => toggleChannel(name)}
                    onDblClick={() => soloChannel(name)}
                    title="Click to show/hide channel • Double-click to isolate"
                    class={`flex items-center gap-1.5 shrink-0 px-1.5 py-0.5 rounded transition-opacity cursor-pointer hover:bg-bg-elevated ${
                      isHidden() ? "opacity-35 line-through" : "opacity-100"
                    }`}
                  >
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      style={{ "background-color": color }}
                    />
                    <span class="text-text-muted ui-trim">{name}:</span>
                    <span class="text-text-primary font-semibold ui-trim">
                      {(() => {
                        const num = val();
                        return num !== undefined ? formatDisplayValue(num) : "—";
                      })()}
                    </span>
                  </button>
                );
              }}
            </For>
          </Show>
        </div>

        {/* Plot Controls */}
        <div class="flex items-center gap-1 shrink-0 font-sans text-[11px]">
          <button
            type="button"
            onClick={togglePause}
            disabled={props.frames.length === 0 && !isPaused()}
            class={`h-6 px-2 flex items-center gap-1 rounded border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              isPaused()
                ? "bg-bg-hover border-border-strong text-text-primary"
                : "bg-bg-elevated hover:bg-bg-hover border-border-subtle text-text-muted hover:text-text-primary"
            }`}
            title={isPaused() ? "Resume live plotting" : "Pause waveform to inspect"}
          >
            <Show when={isPaused()} fallback={<Pause size={11} />}>
              <Play size={11} />
            </Show>
            <span class="ui-trim">{isPaused() ? "Paused" : "Live"}</span>
          </button>

          <SelectMenu
            size="xs"
            searchable={false}
            monospace
            menuAlign="right"
            value={String(windowSize())}
            options={WINDOW_OPTIONS.map((n) => ({ value: String(n), label: `${n} pts` }))}
            onChange={(val) => setWindowSize(Number(val))}
            minMenuWidth={88}
            triggerClass="bg-bg-elevated hover:bg-bg-hover"
            ariaLabel="Visible sample window"
          />

          <button
            type="button"
            onClick={toggleLockScale}
            disabled={channels().length === 0}
            class={`h-6 w-6 flex items-center justify-center rounded border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              lockedScale()
                ? "bg-bg-hover border-border-strong text-text-primary"
                : "bg-bg-elevated hover:bg-bg-hover border-border-subtle text-text-muted hover:text-text-primary"
            }`}
            title={lockedScale() ? "Unlock Y-axis auto-scale" : "Lock current Y-axis scale"}
          >
            <Show when={lockedScale()} fallback={<Unlock size={11} />}>
              <Lock size={11} />
            </Show>
          </button>

          <button
            type="button"
            onClick={handleExportPng}
            disabled={visibleFrames().length === 0 || visibleChannels().length === 0}
            class={`${PLOT_ICON_BTN_CLASS} hover:text-accent-text`}
            title="Export waveform snapshot as PNG"
          >
            <Camera size={11} />
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={activeSourceFrames().length === 0}
            class={`${PLOT_ICON_BTN_CLASS} hover:text-text-primary`}
            title="Export waveform data as CSV"
          >
            <Download size={11} />
          </button>

          <button
            type="button"
            onClick={handleClearPlot}
            disabled={props.frames.length === 0 && !isPaused()}
            class={`${PLOT_ICON_BTN_CLASS} hover:text-[#EF4444]`}
            title="Clear Plotter"
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>

      {/* Canvas Viewport */}
      <div
        ref={viewportRef}
        onMouseMove={handlePointerMove}
        onMouseLeave={() => setHoverIdx(null)}
        class="flex-1 w-full relative overflow-hidden min-h-0"
      >
        <Show
          when={activeSourceFrames().length > 0}
          fallback={
            <div class="w-full h-full flex flex-col items-center justify-center text-center p-6 text-text-muted">
              <p class="text-xs font-sans font-medium text-text-muted">
                Waiting for numeric serial data...
              </p>
              <p class="text-[11px] font-mono mt-1 text-text-muted">
                Print values from your sketch:{" "}
                <span class="text-accent-text">Serial.println(val);</span> or{" "}
                <span class="text-accent-text">Serial.print("t:"); Serial.println(val);</span>
              </p>
            </div>
          }
        >
          <canvas ref={canvasRef} class="w-full h-full block" />

          {/* Hover Telemetry Readout */}
          <Show when={hoveredFrame()}>
            {(frame) => (
              <div class="pointer-events-none absolute top-2 right-3 bg-bg-surface/90 border border-border-subtle rounded px-2 py-1 text-[10px] font-mono text-text-secondary space-y-0.5">
                <div class="text-text-muted">
                  #{frame().seq} • {formatFrameTime(frame().ts)}
                </div>
                <For each={visibleChannels()}>
                  {(ch) => {
                    const val = () => frame().values[ch];
                    const idx = () => channels().indexOf(ch);
                    const color = () => getChannelColor(idx() >= 0 ? idx() : 0);
                    return (
                      <Show when={val() !== undefined}>
                        <div class="flex items-center justify-between gap-3">
                          <span class="flex items-center gap-1.5">
                            <span
                              class="w-1.5 h-1.5 rounded-full"
                              style={{ "background-color": color() }}
                            />
                            <span class="text-text-muted">{ch}</span>
                          </span>
                          <span class="text-text-primary font-semibold">
                            {formatDisplayValue(val()!)}
                          </span>
                        </div>
                      </Show>
                    );
                  }}
                </For>
              </div>
            )}
          </Show>
        </Show>
      </div>
    </div>
  );
};
