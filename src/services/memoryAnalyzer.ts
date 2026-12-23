import { getCurrentWindowLabel, invokeCommand } from "./ipc.ts";
import { isTauri } from "./utils.ts";
import type { DecodedFrame } from "./backtraceParser.ts";

export interface MemorySymbolEntry {
  name: string;
  section: string;
  sizeBytes: number;
  kind: "flash" | "ram" | "other" | string;
}

export interface MemoryReport {
  fqbn: string;
  elfPath: string;
  textBytes: number;
  dataBytes: number;
  bssBytes: number;
  flashUsedBytes: number;
  ramUsedBytes: number;
  flashLimitBytes?: number | null;
  ramLimitBytes?: number | null;
  flashPercent?: number | null;
  ramPercent?: number | null;
  topConsumers: MemorySymbolEntry[];
}

export async function decodeBacktrace(
  addresses: string[],
  fqbn?: string,
  elfPath?: string
): Promise<DecodedFrame[]> {
  if (!isTauri()) {
    return addresses.map((addr) => ({
      address: addr,
      functionName: "browserFallbackFrame()",
      filePath: null,
      line: null,
      column: null,
    }));
  }
  return await invokeCommand<DecodedFrame[]>("decode_backtrace", {
    fqbn: fqbn || null,
    elfPath: elfPath || null,
    addresses,
    windowLabel: getCurrentWindowLabel(),
  });
}

export async function setSerialDtr(portName: string, level: boolean): Promise<void> {
  if (!isTauri() || !portName) return;
  await invokeCommand("set_serial_dtr", { portName, level });
}

export async function setSerialRts(portName: string, level: boolean): Promise<void> {
  if (!isTauri() || !portName) return;
  await invokeCommand("set_serial_rts", { portName, level });
}

export async function pulseBoardReset(portName: string, method?: string): Promise<void> {
  if (!isTauri() || !portName) return;
  await invokeCommand("pulse_board_reset", { portName, method: method || null });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
