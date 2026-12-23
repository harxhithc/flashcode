import type { PlotterFrame } from "../services/serialPlotterParser";

export const CHANNEL_COLORS = [
  "#00F0FF", // Cyan
  "#10B981", // Emerald
  "#F59E0B", // Amber
  "#EC4899", // Pink
  "#8B5CF6", // Purple
  "#38BDF8", // Sky Blue
  "#EF4444", // Red
  "#34D399", // Mint
  "#A3E635", // Lime
  "#FB923C", // Orange
  "#E879F9", // Fuchsia
  "#60A5FA", // Blue
] as const;

export function getChannelColor(index: number): string {
  return CHANNEL_COLORS[index % CHANNEL_COLORS.length] ?? "#00F0FF";
}

export interface NiceScale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

export interface PlotLayout {
  padLeft: number;
  padRight: number;
  plotW: number;
}

function niceNumber(range: number, round: boolean): number {
  const exp = Math.floor(Math.log10(range));
  const frac = range / Math.pow(10, exp);
  let niceFrac: number;

  if (round) {
    if (frac < 1.5) niceFrac = 1;
    else if (frac < 3) niceFrac = 2;
    else if (frac < 7) niceFrac = 5;
    else niceFrac = 10;
  } else {
    if (frac <= 1) niceFrac = 1;
    else if (frac <= 2) niceFrac = 2;
    else if (frac <= 5) niceFrac = 5;
    else niceFrac = 10;
  }

  return niceFrac * Math.pow(10, exp);
}

export function computeNiceScale(rawMin: number, rawMax: number, maxTicks = 5): NiceScale {
  let min = rawMin;
  let max = rawMax;

  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] };
  }

  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  } else {
    const pad = (max - min) * 0.06;
    min -= pad;
    max += pad;
  }

  const range = niceNumber(max - min, false);
  const step = niceNumber(range / Math.max(2, maxTicks - 1), true);
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;

  const ticks: number[] = [];
  const count = Math.min(12, Math.round((niceMax - niceMin) / step));
  for (let i = 0; i <= count; i++) {
    const t = niceMin + i * step;
    ticks.push(Math.abs(t) < step * 1e-9 ? 0 : Number(t.toPrecision(12)));
  }

  return { min: niceMin, max: niceMax, step, ticks };
}

export function formatTickValue(val: number, step: number): string {
  if (Math.abs(val) >= 1_000_000 || (val !== 0 && Math.abs(val) < 0.001)) {
    return val.toExponential(2);
  }
  const decimals = step >= 1 ? 0 : Math.min(4, Math.max(0, Math.ceil(-Math.log10(step))));
  return val.toFixed(decimals);
}

export function formatDisplayValue(val: number): string {
  if (!Number.isFinite(val)) return "—";
  if (Number.isInteger(val)) return String(val);
  if (Math.abs(val) >= 1000) return val.toFixed(1);
  if (Math.abs(val) < 0.01 && val !== 0) return val.toExponential(2);
  return val.toFixed(2);
}

export function formatFrameTime(ts: number): string {
  const d = new Date(ts);
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${h}:${m}:${s}.${ms}`;
}

export interface DrawPlotParams {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  frames: PlotterFrame[];
  allChans: string[];
  visChans: string[];
  scale: NiceScale;
  windowSize: number;
  hoverIdx: number | null;
  theme?: "dark" | "light";
  dpr?: number;
}

export function drawPlotCanvas(params: DrawPlotParams): PlotLayout | null {
  const {
    canvas,
    width,
    height,
    frames,
    allChans,
    visChans,
    scale,
    windowSize,
    hoverIdx,
    theme = "dark",
    dpr = window.devicePixelRatio || 1,
  } = params;
  const isLight = theme === "light";
  const bgColor = isLight ? "#EEF2F6" : "#0D0D0F";
  const zeroLineColor = isLight ? "#CBD5E1" : "#2E2E36";
  const gridLineColor = isLight ? "#E2E8F0" : "#1A1A1E";
  const zeroTextColor = isLight ? "#475569" : "#A1A1AA";
  const tickTextColor = isLight ? "#64748B" : "#71717A";
  const crosshairColor = isLight ? "#94A3B8" : "#3F3F46";
  if (width <= 0 || height <= 0) return null;

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, width, height);

  if (frames.length === 0 || visChans.length === 0) {
    ctx.restore();
    return null;
  }

  ctx.font = "10px ui-monospace, monospace";
  let maxLabelW = 0;
  for (const tick of scale.ticks) {
    const w = ctx.measureText(formatTickValue(tick, scale.step)).width;
    if (w > maxLabelW) maxLabelW = w;
  }

  const padLeft = Math.max(44, Math.ceil(maxLabelW) + 14);
  const padRight = 16;
  const padTop = 14;
  const padBottom = 18;
  const plotW = Math.max(10, width - padLeft - padRight);
  const plotH = Math.max(10, height - padTop - padBottom);
  const layout: PlotLayout = { padLeft, padRight, plotW };
  const ySpan = scale.max - scale.min || 1;

  ctx.lineWidth = 1;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  for (const tick of scale.ticks) {
    const norm = (tick - scale.min) / ySpan;
    const yPos = padTop + plotH - norm * plotH;
    ctx.strokeStyle = tick === 0 ? zeroLineColor : gridLineColor;
    ctx.beginPath();
    ctx.moveTo(padLeft, yPos);
    ctx.lineTo(width - padRight, yPos);
    ctx.stroke();

    ctx.fillStyle = tick === 0 ? zeroTextColor : tickTextColor;
    ctx.fillText(formatTickValue(tick, scale.step), padLeft - 8, yPos);
  }

  const totalSlots = Math.max(windowSize - 1, frames.length - 1, 1);
  const stepX = plotW / totalSlots;
  const startSlot = Math.max(0, totalSlots - (frames.length - 1));
  const showPointDots = frames.length <= 45;

  for (let c = 0; c < visChans.length; c++) {
    const name = visChans[c];
    if (!name) continue;
    const paletteIdx = allChans.indexOf(name);
    const color = getChannelColor(paletteIdx >= 0 ? paletteIdx : c);

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.75;
    ctx.lineJoin = frames.length > 100 ? "miter" : "round";
    ctx.lineCap = frames.length > 100 ? "butt" : "round";
    ctx.beginPath();

    let segmentOpen = false;
    const collectCoords = showPointDots;
    const coords: Array<{ x: number; y: number }> = [];
    let pointCount = 0;
    let lastPt: { x: number; y: number } | null = null;
    const stride = frames.length > plotW ? Math.floor(frames.length / plotW) : 1;

    for (let i = 0; i < frames.length; i += stride) {
      const frame = frames[i];
      const val = frame?.values[name];
      if (val === undefined || !Number.isFinite(val)) {
        segmentOpen = false;
        continue;
      }
      const x = padLeft + (startSlot + i) * stepX;
      const y = padTop + plotH - ((val - scale.min) / ySpan) * plotH;
      pointCount++;
      lastPt = { x, y };
      if (collectCoords) {
        coords.push(lastPt);
      }

      if (!segmentOpen) {
        ctx.moveTo(x, y);
        segmentOpen = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    if (pointCount === 1 && lastPt) {
      ctx.beginPath();
      ctx.arc(lastPt.x, lastPt.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (showPointDots && coords.length > 0) {
      for (const pt of coords) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.25, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < frames.length) {
    const hoveredFrame = frames[hoverIdx];
    const hx = padLeft + (startSlot + hoverIdx) * stepX;
    ctx.strokeStyle = crosshairColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, padTop);
    ctx.lineTo(hx, padTop + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    for (let c = 0; c < visChans.length; c++) {
      const name = visChans[c];
      if (!name || !hoveredFrame) continue;
      const val = hoveredFrame.values[name];
      if (val === undefined || !Number.isFinite(val)) continue;
      const paletteIdx = allChans.indexOf(name);
      const color = getChannelColor(paletteIdx >= 0 ? paletteIdx : c);
      const hy = padTop + plotH - ((val - scale.min) / ySpan) * plotH;

      ctx.fillStyle = bgColor;
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(hx, hy, 2.75, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
  return layout;
}

export interface PlotSnapshotParams {
  frames: PlotterFrame[];
  allChans: string[];
  visChans: string[];
  latestValues: Record<string, number>;
  scale: NiceScale;
  windowSize: number;
  theme?: "dark" | "light";
}

/** Renders a self-contained high-DPI Plotter PNG canvas with legend header and subtle footer. */
export function renderPlotSnapshotCanvas(params: PlotSnapshotParams): HTMLCanvasElement | null {
  const { frames, allChans, visChans, latestValues, scale, windowSize, theme = "dark" } = params;
  if (frames.length === 0 || visChans.length === 0) return null;

  const width = 1200;
  const headerH = 44;
  const footerH = 34;
  const plotH = 602;
  const height = headerH + plotH + footerH;
  const dpr = 2;

  const isLight = theme === "light";
  const chromeBg = isLight ? "#F8FAFC" : "#141416";
  const borderCol = isLight ? "#CBD5E1" : "#27272A";
  const textCol = isLight ? "#0F172A" : "#E4E4E7";
  const mutedCol = isLight ? "#64748B" : "#71717A";

  const plotCanvas = document.createElement("canvas");
  drawPlotCanvas({
    canvas: plotCanvas,
    width,
    height: plotH,
    frames,
    allChans,
    visChans,
    scale,
    windowSize,
    hoverIdx: null,
    theme,
    dpr,
  });

  const out = document.createElement("canvas");
  out.width = width * dpr;
  out.height = height * dpr;
  const ctx = out.getContext("2d");
  if (!ctx) return null;

  ctx.scale(dpr, dpr);
  ctx.fillStyle = chromeBg;
  ctx.fillRect(0, 0, width, height);

  // Header strip with active channel pills
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, headerH - 0.5);
  ctx.lineTo(width, headerH - 0.5);
  ctx.stroke();

  let cursorX = 18;
  ctx.font = "600 12px ui-monospace, monospace";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (let i = 0; i < visChans.length; i++) {
    const ch = visChans[i];
    if (!ch) continue;
    const paletteIdx = allChans.indexOf(ch);
    const color = getChannelColor(paletteIdx >= 0 ? paletteIdx : i);
    const val = latestValues[ch];
    const label = val !== undefined ? `${ch}: ${formatDisplayValue(val)}` : ch;
    const labelW = ctx.measureText(label).width;
    if (cursorX + 16 + labelW > width - 18) break;

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cursorX + 4, headerH / 2, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = textCol;
    ctx.fillText(label, cursorX + 13, headerH / 2);
    cursorX += 28 + labelW;
  }

  // Blit rendered plot body
  ctx.drawImage(plotCanvas, 0, headerH, width, plotH);

  // Subtle footer strip
  const footerTop = headerH + plotH;
  ctx.fillStyle = chromeBg;
  ctx.fillRect(0, footerTop, width, footerH);
  ctx.beginPath();
  ctx.moveTo(0, footerTop + 0.5);
  ctx.lineTo(width, footerTop + 0.5);
  ctx.stroke();

  ctx.font = "11px ui-monospace, monospace";
  ctx.fillStyle = mutedCol;
  ctx.textAlign = "left";
  const lastTs = frames[frames.length - 1]?.ts ?? Date.now();
  ctx.fillText(`${frames.length} samples • ${formatFrameTime(lastTs)}`, 18, footerTop + footerH / 2);

  ctx.textAlign = "right";
  ctx.fillText("Plotted with FlashCode", width - 18, footerTop + footerH / 2);

  return out;
}
