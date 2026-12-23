export type UpdatePhase =
  | "idle"
  | "checking"
  | "available"
  | "uptodate"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

export type ReleaseChannel = "stable";

import { SETTINGS_KEYS, resolveStorageAdapter, type StorageLike } from "./settingsStore.ts";
import { logger } from "./logger.ts";

export type { StorageLike };

export interface PersistedCheckMeta {
  lastChecked: number | null;
  lastCheckError: string | null;
  lastCheckStatus: "ok" | "error" | null;
}

export interface CloseInstallDecision {
  install: boolean;
  hideWindowDuringInstall: boolean;
  blockedReason?: string;
}

export const INITIAL_BOOT_CHECK_DELAY_MS = 1200;
export const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const RETRY_BACKOFF_DELAYS_MS = [15_000, 60_000, 300_000] as const;

export const STORAGE_KEY_DISABLE_AUTO = SETTINGS_KEYS.UPDATE_AUTO_ENABLED;
export const STORAGE_KEY_LAST_CHECK = SETTINGS_KEYS.UPDATE_LAST_CHECK;
export const STORAGE_KEY_LAST_ERROR = SETTINGS_KEYS.UPDATE_LAST_ERROR;
export const STORAGE_KEY_LAST_STATUS = SETTINGS_KEYS.UPDATE_LAST_STATUS;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  return resolveStorageAdapter(storage);
}

export function loadAutoUpdateEnabled(storage?: StorageLike | null): boolean {
  const s = resolveStorage(storage);
  if (!s) return true;
  try {
    return s.getItem(STORAGE_KEY_DISABLE_AUTO) !== "true";
  } catch (err: unknown) {
    logger.debug("updater", "failed to read auto-update preference", err);
    return true;
  }
}

export function saveAutoUpdateEnabled(enabled: boolean, storage?: StorageLike | null): void {
  const s = resolveStorage(storage);
  if (!s) return;
  try {
    s.setItem(STORAGE_KEY_DISABLE_AUTO, (!enabled).toString());
  } catch (err: unknown) {
    logger.debug("updater", "failed to persist auto-update preference", err);
  }
}

export function loadPersistedCheckMeta(storage?: StorageLike | null): PersistedCheckMeta {
  const s = resolveStorage(storage);
  if (!s) {
    return { lastChecked: null, lastCheckError: null, lastCheckStatus: null };
  }
  try {
    const rawTs = s.getItem(STORAGE_KEY_LAST_CHECK);
    const parsedTs = rawTs ? Number(rawTs) : NaN;
    const lastChecked = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : null;

    const rawStatus = s.getItem(STORAGE_KEY_LAST_STATUS);
    const lastCheckStatus = rawStatus === "ok" || rawStatus === "error" ? rawStatus : null;

    const rawErr = s.getItem(STORAGE_KEY_LAST_ERROR);
    const lastCheckError = rawErr && rawErr.trim().length > 0 ? rawErr : null;

    return { lastChecked, lastCheckError, lastCheckStatus };
  } catch {
    return { lastChecked: null, lastCheckError: null, lastCheckStatus: null };
  }
}

export function savePersistedCheckMeta(meta: PersistedCheckMeta, storage?: StorageLike | null): void {
  const s = resolveStorage(storage);
  if (!s) return;
  try {
    if (meta.lastChecked !== null && Number.isFinite(meta.lastChecked)) {
      s.setItem(STORAGE_KEY_LAST_CHECK, String(meta.lastChecked));
    }
    if (meta.lastCheckStatus) {
      s.setItem(STORAGE_KEY_LAST_STATUS, meta.lastCheckStatus);
    } else {
      s.removeItem(STORAGE_KEY_LAST_STATUS);
    }
    if (meta.lastCheckError) {
      s.setItem(STORAGE_KEY_LAST_ERROR, meta.lastCheckError);
    } else {
      s.removeItem(STORAGE_KEY_LAST_ERROR);
    }
  } catch (err: unknown) {
    logger.debug("updater", "failed to persist update check metadata", err);
  }
}

export function getRetryDelayMs(retryAttempt: number): number | null {
  if (retryAttempt < 0 || retryAttempt >= RETRY_BACKOFF_DELAYS_MS.length) {
    return null;
  }
  return RETRY_BACKOFF_DELAYS_MS[retryAttempt] ?? null;
}

export function classifyUpdaterError(err: unknown): { message: string; transient: boolean } {
  const raw = String((err as { message?: unknown })?.message || err || "").trim();
  const lower = raw.toLowerCase();

  if (lower.includes("signature") || lower.includes("minisign") || lower.includes("pubkey")) {
    return {
      message: "Security check failed: release Ed25519 signature verification mismatch.",
      transient: false,
    };
  }
  if (
    lower.includes("valid release json") ||
    lower.includes("404") ||
    lower.includes("not found")
  ) {
    return {
      message: "Could not fetch release manifest (HTTP 404). Verify GitHub releases asset latest.json exists.",
      transient: true,
    };
  }
  if (
    lower.includes("dns") ||
    lower.includes("error sending request") ||
    lower.includes("connect") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("network") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504") ||
    lower.includes("429")
  ) {
    return {
      message: "Offline or update server unreachable. Check your internet connection.",
      transient: true,
    };
  }

  return {
    message: raw.length > 0 && raw.length < 160 ? raw : "Unable to reach update server.",
    transient: true,
  };
}

/**
 * Microcontroller Hardware Safety Check.
 * Blocks restart/install if firmware uploading or compiling is active.
 */
export function checkHardwareSafety(isCompiling: boolean, isUploading: boolean): {
  safe: boolean;
  reason?: string;
} {
  if (isUploading) {
    return {
      safe: false,
      reason: "Firmware flashing is currently in progress! Restarting now may corrupt the target microcontroller.",
    };
  }
  if (isCompiling) {
    return {
      safe: false,
      reason: "Firmware compilation is active. Wait for the build to finish.",
    };
  }
  return { safe: true };
}

/**
 * Determines whether closing the desktop window should finalize a staged update.
 * Seamless packages (AppImage/NSIS) install automatically on exit; elevated packages
 * (.deb) only install on exit when explicitly armed by the user to avoid surprise prompts.
 */
export function shouldInstallOnClose(params: {
  phase: UpdatePhase;
  hasActiveUpdate: boolean;
  isDevBuild: boolean;
  supportsSilentExitInstall: boolean;
  applyOnExitRequested: boolean;
  isCompiling: boolean;
  isUploading: boolean;
}): CloseInstallDecision {
  if (params.phase !== "ready" || !params.hasActiveUpdate || params.isDevBuild) {
    return { install: false, hideWindowDuringInstall: false };
  }

  if (!params.supportsSilentExitInstall && !params.applyOnExitRequested) {
    return { install: false, hideWindowDuringInstall: false };
  }

  const safety = checkHardwareSafety(params.isCompiling, params.isUploading);
  if (!safety.safe) {
    return {
      install: false,
      hideWindowDuringInstall: false,
      ...(safety.reason !== undefined ? { blockedReason: safety.reason } : {}),
    };
  }

  return {
    install: true,
    hideWindowDuringInstall: params.supportsSilentExitInstall,
  };
}
