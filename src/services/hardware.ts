import { invokeCommand, getCurrentWindowLabel } from "./ipc.ts";
import { isTauri, parseAppError, safeFetchJson } from "./utils.ts";
import { discoverOtaDevices, isOtaPort, mergePortTargets, type PortTarget } from "./ota.ts";
import { getBaseFqbn } from "./fqbn.ts";
import { logger } from "./logger.ts";

export interface BoardInfo {
  name: string;
  fqbn: string;
  architecture: string;
  family?: string;
  platformName?: string;
  platformId?: string;
  isInstalled?: boolean;
}

export type SerialPortInfo = PortTarget;

/** Compares two detected port lists ignoring order and object identity to avoid redundant writes. */
export function arePortListsEqual(prev: SerialPortInfo[], next: SerialPortInfo[]): boolean {
  if (prev.length !== next.length) return false;
  if (prev.length === 0) return true;
  const sortKey = (p: SerialPortInfo) =>
    `${p.port_name}\0${p.description}\0${p.isOta ? 1 : 0}\0${p.authRequired ? 1 : 0}`;
  const a = prev.map(sortKey).sort();
  const b = next.map(sortKey).sort();
  return a.every((val, idx) => val === b[idx]);
}

const LAST_BOARD_INFO_KEY = "flashcode_last_board_info";

export function loadCachedBoardInfo(): BoardInfo | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LAST_BOARD_INFO_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      "fqbn" in parsed &&
      "name" in parsed &&
      typeof (parsed as BoardInfo).fqbn === "string" &&
      typeof (parsed as BoardInfo).name === "string"
    ) {
      return parsed as BoardInfo;
    }
  } catch {
    // Non-fatal cache read error
  }
  return null;
}

export function saveCachedBoardInfo(board: BoardInfo | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (board) {
      localStorage.setItem(LAST_BOARD_INFO_KEY, JSON.stringify(board));
    } else {
      localStorage.removeItem(LAST_BOARD_INFO_KEY);
    }
  } catch {
    // Non-fatal cache write error
  }
}

export async function getDefaultBoards(force = false, signal?: AbortSignal): Promise<BoardInfo[]> {
  if (isTauri()) {
    return await invokeCommand<BoardInfo[]>("get_default_boards");
  }

  const url = force ? "/api/boards?refresh=true" : "/api/boards";
  const res = await fetch(url, { ...(signal ? { signal } : {}) });
  const data = await safeFetchJson<BoardInfo[]>(res);
  if (!Array.isArray(data)) throw new Error("Failed to fetch boards from engine");
  return data;
}

export function mergeFreshUsbPorts<T extends SerialPortInfo>(
  currentPorts: readonly T[],
  freshUsbPorts: readonly T[]
): T[] {
  const existingOta = currentPorts.filter((p) => p.isOta || isOtaPort(p.port_name));
  const seen = new Set(freshUsbPorts.map((p) => p.port_name));
  const merged = [...freshUsbPorts];
  for (const ota of existingOta) {
    if (!seen.has(ota.port_name)) {
      seen.add(ota.port_name);
      merged.push(ota);
    }
  }
  return merged;
}

export function reconcilePortList(
  prev: SerialPortInfo[],
  next: SerialPortInfo[],
  currentSelected: SerialPortInfo | null,
  savedPortName: string
): {
  ports: SerialPortInfo[];
  changed: boolean;
  nextSelected: SerialPortInfo | null;
  added: SerialPortInfo[];
  removed: SerialPortInfo[];
} {
  const changed = !arePortListsEqual(prev, next);
  const prevNames = new Set(prev.map((p) => p.port_name));
  const nextNames = new Set(next.map((p) => p.port_name));
  const added = next.filter((p) => !prevNames.has(p.port_name));
  const removed = prev.filter((p) => !nextNames.has(p.port_name));

  let nextSelected: SerialPortInfo | null = null;
  const newlyAddedUsb = added.find((p) => !p.isOta && !isOtaPort(p.port_name));
  if (newlyAddedUsb) {
    nextSelected = newlyAddedUsb;
  } else if (currentSelected) {
    nextSelected = next.find((p) => p.port_name === currentSelected.port_name) ?? null;
  }
  if (!nextSelected && next.length > 0) {
    if (savedPortName) {
      nextSelected = next.find((p) => p.port_name === savedPortName) ?? null;
    }
    if (!nextSelected) {
      nextSelected = next[0] ?? null;
    }
  }

  return { ports: next, changed, nextSelected, added, removed };
}

export async function detectUsbPorts(signal?: AbortSignal): Promise<SerialPortInfo[]> {
  if (isTauri()) {
    const usbPorts = await invokeCommand<SerialPortInfo[]>("detect_serial_ports");
    return Array.isArray(usbPorts) ? usbPorts : [];
  }

  const res = await fetch("/api/ports", { ...(signal ? { signal } : {}) });
  const data = await safeFetchJson<SerialPortInfo[]>(res);
  if (!Array.isArray(data)) throw new Error("Failed to query hardware serial ports");
  return data;
}

export async function detectSerialPorts(
  signal?: AbortSignal,
  forceRefresh = false
): Promise<SerialPortInfo[]> {
  if (isTauri()) {
    const [usbPorts, otaDevices] = await Promise.all([
      detectUsbPorts(signal),
      discoverOtaDevices(forceRefresh),
    ]);
    return mergePortTargets(usbPorts, otaDevices);
  }

  return detectUsbPorts(signal);
}

export interface BoardConfigOptionValue {
  value: string;
  valueLabel: string;
  selected?: boolean;
}

export interface BoardConfigOption {
  option: string;
  optionLabel: string;
  values: BoardConfigOptionValue[];
  defaultValue?: string;
}

export interface BoardOptionsResponse {
  success: boolean;
  fqbn: string;
  options: BoardConfigOption[];
  error?: string;
}

export async function getBoardOptions(
  fqbn: string,
  signal?: AbortSignal
): Promise<BoardConfigOption[]> {
  if (!fqbn) return [];
  const baseFqbn = getBaseFqbn(fqbn);
  if (isTauri()) {
    try {
      const opts = await invokeCommand<BoardConfigOption[]>("get_board_options", { fqbn: baseFqbn });
      return Array.isArray(opts) ? opts : [];
    } catch (err: unknown) {
      logger.warn("hardware", `get_board_options failed for ${baseFqbn}`, err);
      return [];
    }
  }

  try {
    const res = await fetch(`/api/boards/options?fqbn=${encodeURIComponent(baseFqbn)}`, {
      ...(signal ? { signal } : {}),
    });
    const data = await safeFetchJson<BoardOptionsResponse>(res);
    return Array.isArray(data?.options) ? data.options : [];
  } catch (err: unknown) {
    logger.warn("hardware", `Failed to fetch board options for ${fqbn}`, err);
    return [];
  }
}

export const STANDARD_BAUD_RATES = [
  300, 1200, 2400, 4800, 9600, 14400, 19200, 28800, 38400, 57600, 74880, 115200, 230400, 250000,
  460800, 500000, 921600, 1000000, 2000000,
];

export function detectSketchBaudRate(code: string): number | null {
  if (!code) return null;
  const match = code.match(/\bSerial(?:[1-3]|USB)?\.begin\s*\(\s*(\d+)\s*\)/);
  if (match && match[1]) {
    const baud = parseInt(match[1], 10);
    if (!isNaN(baud) && baud > 0) return baud;
  }
  return null;
}

export interface PortLockStatus {
  port_name: string;
  is_locked: boolean;
  owner_window?: string;
  owner_title?: string;
  owner_pid?: number;
  is_external_process?: boolean;
}

export async function getPortLockStatuses(): Promise<PortLockStatus[]> {
  if (isTauri()) {
    try {
      return await invokeCommand<PortLockStatus[]>("get_port_lock_statuses");
    } catch (err: unknown) {
      logger.warn("hardware", "Failed to query port locks", err);
    }
  }
  return [];
}

export async function createNewWindow(sketchPath?: string): Promise<string | null> {
  if (isTauri()) {
    try {
      return await invokeCommand<string>("create_new_window", { sketchPath: sketchPath || null });
    } catch (err: unknown) {
      logger.error("hardware", "Failed to spawn new window", err);
    }
  }
  return null;
}

export async function focusWindow(label: string): Promise<boolean> {
  if (isTauri()) {
    try {
      await invokeCommand("focus_window", { label });
      return true;
    } catch (err: unknown) {
      logger.warn("hardware", "Failed to focus window", err);
    }
  }
  return false;
}

export async function transferPortLock(port: string, targetWindow?: string): Promise<boolean> {
  if (isTauri()) {
    try {
      const win = targetWindow || getCurrentWindowLabel();
      await invokeCommand("transfer_port_lock", { port, windowLabel: win });
      return true;
    } catch (err: unknown) {
      logger.warn("hardware", "Failed to transfer port lock", err);
      return false;
    }
  }
  return false;
}

export async function startSerialMonitor(
  port: string,
  baudRate: number,
  windowLabel?: string
): Promise<boolean> {
  if (isTauri()) {
    try {
      const win = windowLabel || getCurrentWindowLabel();
      await invokeCommand("start_serial_monitor", { port, baudRate, windowLabel: win });
      return true;
    } catch (err: unknown) {
      const parsed = parseAppError(err);
      if (parsed.code === "PortLocked") {
        if (parsed.message.startsWith("PORT_UPLOADING:")) {
          throw new Error(parsed.message);
        }
        const owner = parsed.message.startsWith("PORT_LOCKED:")
          ? parsed.message.slice("PORT_LOCKED:".length) || "another window"
          : parsed.message || "another window";
        throw new Error(`PORT_LOCKED:${owner}`);
      }
      if (typeof err === "string" && err.startsWith("PORT_LOCKED:")) {
        const owner = err.split(":")[1] || "another window";
        throw new Error(`PORT_LOCKED:${owner}`);
      }
      logger.warn("hardware", "Failed to start serial monitor", err);
      return false;
    }
  }
  return false;
}

export async function stopSerialMonitor(
  port?: string,
  windowLabel?: string
): Promise<boolean> {
  if (isTauri()) {
    try {
      const win = windowLabel || getCurrentWindowLabel();
      await invokeCommand("stop_serial_monitor", { port: port || null, windowLabel: win });
      return true;
    } catch (err: unknown) {
      logger.warn("hardware", "Failed to stop serial monitor", err);
      return false;
    }
  }
  return false;
}

export async function sendSerialData(
  data: string,
  port?: string,
  windowLabel?: string
): Promise<boolean> {
  if (isTauri()) {
    try {
      const win = windowLabel || getCurrentWindowLabel();
      await invokeCommand("send_serial_data", { data, port: port || null, windowLabel: win });
      return true;
    } catch (err: unknown) {
      logger.warn("hardware", "Failed to send serial data", err);
      return false;
    }
  }
  return false;
}

export async function resetTargetBoard(
  port?: string,
  windowLabel?: string
): Promise<boolean> {
  if (isTauri()) {
    try {
      const win = windowLabel || getCurrentWindowLabel();
      await invokeCommand("reset_target_board", { port: port || null, windowLabel: win });
      return true;
    } catch (err: unknown) {
      logger.warn("hardware", "Failed to reset target board", err);
      return false;
    }
  }
  return false;
}
