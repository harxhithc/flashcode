import { stripAnsi } from "./ansi.ts";

export interface ChannelPoint {
  name: string;
  value: number;
}

export interface PlotterFrame {
  seq: number;
  ts: number;
  values: Record<string, number>;
}

export const MAX_PLOTTER_CHANNELS = 16;

const LEADING_TIMESTAMP_REGEX = /^\[\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?\]\s*/;
const STRICT_NUMBER_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const LABELED_PAIR_REGEX =
  /^\s*["']?([A-Za-z_][A-Za-z0-9_.\- ]{0,31}?)["']?\s*[:=]\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(?:[,;\t ]+|$)/;

const SYSTEM_PREFIXES = [
  "[serial",
  "[flashcode",
  "[compiler",
  "[uploader",
  "[ccache",
  "[port",
  "[hardware",
  "[tx]",
];

/**
 * Strictly parse a complete line of serial UART output into telemetry points.
 * Rejects non-telemetry prose, partial numbers with units (e.g. "12ms"),
 * hex literals (e.g. "0x1e950f"), and FlashCode/uploader status lines.
 */
export function parsePlotterLine(rawLine: string): ChannelPoint[] {
  let line = stripAnsi(rawLine).trim();
  if (!line) return [];

  line = line.replace(LEADING_TIMESTAMP_REGEX, "").trim();
  if (!line) return [];

  const lower = line.toLowerCase();
  if (SYSTEM_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return [];
  }
  if (/^https?:\/\//i.test(line)) {
    return [];
  }

  // Mode 1: Labeled pairs (e.g., "temp: 24.5, hum: 60" or "ax=0.12 ay=-0.98")
  if (line.includes(":") || line.includes("=")) {
    const labeled: ChannelPoint[] = [];
    let rest = line;

    while (rest.length > 0) {
      const match = LABELED_PAIR_REGEX.exec(rest);
      if (!match) {
        return [];
      }

      const rawKey = (match[1] ?? "").trim();
      const rawNum = match[2] ?? "";
      // Reject prose sentences containing colons ("Error reading sensor: 12")
      if (!rawKey || rawKey.split(/\s+/).length > 2) {
        return [];
      }

      const val = Number(rawNum);
      if (!Number.isFinite(val)) {
        return [];
      }

      labeled.push({ name: rawKey, value: val });
      if (labeled.length >= MAX_PLOTTER_CHANNELS) {
        break;
      }
      rest = rest.slice(match[0].length);
    }

    return labeled;
  }

  // Mode 2: Unlabeled delimited numbers ("58", "12.5, 45.1, -3.2", "1.2e-3 4.5")
  const tokens = line.split(/[,;\t ]+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const points: ChannelPoint[] = [];
  for (let i = 0; i < tokens.length && points.length < MAX_PLOTTER_CHANNELS; i++) {
    const tok = tokens[i] ?? "";
    if (!STRICT_NUMBER_REGEX.test(tok)) {
      return [];
    }
    const val = Number(tok);
    if (!Number.isFinite(val)) {
      return [];
    }
    points.push({
      name: tokens.length === 1 ? "Value" : `Ch ${i + 1}`,
      value: val,
    });
  }

  return points;
}

/**
 * Buffers raw UART byte chunks and emits only complete newline-terminated lines,
 * preventing split numbers across read boundaries (e.g. "5" + "8\r\n") from
 * producing corrupted intermediate data points.
 */
export class SerialLineAccumulator {
  private buffer = "";
  private pendingCR = false;

  pushChunk(chunk: string): string[] {
    if (!chunk) return [];
    const lines: string[] = [];

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (this.pendingCR) {
        this.pendingCR = false;
        if (ch === "\n") {
          lines.push(this.buffer);
          this.buffer = "";
          continue;
        } else {
          // Standalone '\r' terminated previous line cleanly
          lines.push(this.buffer);
          this.buffer = "";
        }
      }

      if (ch === "\r") {
        if (i + 1 < chunk.length && chunk[i + 1] === "\n") {
          i++;
          lines.push(this.buffer);
          this.buffer = "";
        } else if (i + 1 < chunk.length) {
          lines.push(this.buffer);
          this.buffer = "";
        } else {
          this.pendingCR = true;
        }
      } else if (ch === "\n") {
        lines.push(this.buffer);
        this.buffer = "";
      } else {
        // Bound single line length to prevent runaway binary noise OOM
        if (this.buffer.length < 4096) {
          this.buffer += ch;
        }
      }
    }

    return lines;
  }

  reset(): void {
    this.buffer = "";
    this.pendingCR = false;
  }
}
