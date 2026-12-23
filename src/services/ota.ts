import { isTauri, invokeCommand } from "./ipc.ts";
import { logger } from "./logger.ts";

export interface OtaDeviceInfo {
  id: string;
  hostname: string;
  ipAddress: string;
  port: number;
  board?: string | null;
  authRequired: boolean;
  tcpCheck: boolean;
  lastSeenEpoch: number;
}

export interface PortTarget {
  port_name: string;
  description: string;
  vendor_id?: string;
  product_id?: string;
  manufacturer?: string;
  isOta?: boolean;
  hostname?: string;
  ipAddress?: string;
  otaPort?: number;
  boardHint?: string;
  authRequired?: boolean;
}

export function isOtaPort(portName: string | null | undefined): boolean {
  return Boolean(portName && portName.trim().toLowerCase().startsWith("ota://"));
}

export function extractOtaIp(portName: string): string {
  const trimmed = portName.trim().replace(/^ota:\/\//i, "");
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(1, end) : trimmed;
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx > 0 && !trimmed.includes("::")) {
    return trimmed.slice(0, colonIdx);
  }
  return trimmed;
}

export function otaDeviceToPortTarget(dev: OtaDeviceInfo): PortTarget {
  return {
    port_name: dev.id,
    description: `${dev.hostname} (${dev.ipAddress}:${dev.port})`,
    isOta: true,
    hostname: dev.hostname,
    ipAddress: dev.ipAddress,
    otaPort: dev.port,
    ...(dev.board ? { boardHint: dev.board } : {}),
    authRequired: dev.authRequired,
  };
}

export function mergePortTargets<T extends PortTarget>(usbPorts: T[], otaDevices: OtaDeviceInfo[]): T[] {
  const seen = new Set(usbPorts.map((p) => p.port_name));
  const merged: T[] = [...usbPorts];
  for (const dev of otaDevices) {
    const target = otaDeviceToPortTarget(dev) as T;
    if (!seen.has(target.port_name)) {
      seen.add(target.port_name);
      merged.push(target);
    }
  }
  return merged;
}

export async function discoverOtaDevices(forceRefresh = false): Promise<OtaDeviceInfo[]> {
  if (!isTauri()) {
    return [];
  }
  try {
    return await invokeCommand<OtaDeviceInfo[]>("discover_ota_devices", { forceRefresh });
  } catch (err: unknown) {
    logger.warn("ota", "discover OTA devices failed", err);
    return [];
  }
}

export async function addManualOtaDevice(
  ip: string,
  port?: number,
  hostname?: string
): Promise<OtaDeviceInfo> {
  const trimmed = ip.trim();
  if (!trimmed) {
    throw new Error("Please enter an IP address.");
  }
  if (!isTauri()) {
    const otaPort = port ?? 3232;
    return {
      id: `ota://${trimmed}:${otaPort}`,
      hostname: hostname?.trim() || trimmed,
      ipAddress: trimmed,
      port: otaPort,
      board: "Manual OTA",
      authRequired: false,
      tcpCheck: false,
      lastSeenEpoch: Math.floor(Date.now() / 1000),
    };
  }
  return await invokeCommand<OtaDeviceInfo>("add_manual_ota_device", {
    ip: trimmed,
    port: port ?? null,
    hostname: hostname ?? null,
  });
}

export async function setOtaPassword(deviceKey: string, password: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invokeCommand("set_ota_password", { deviceKey, password });
}

export async function getHasOtaPassword(deviceKey: string): Promise<boolean> {
  if (!isTauri()) {
    return false;
  }
  try {
    return await invokeCommand<boolean>("get_has_ota_password", { deviceKey });
  } catch (err: unknown) {
    logger.warn("ota", "get OTA password state failed", err);
    return false;
  }
}
