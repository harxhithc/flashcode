import { check, type CheckOptions, type Update } from "@tauri-apps/plugin-updater";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { createSignal } from "solid-js";
import { logger } from "../logger.ts";
import { refreshGovernancePolicy } from "../policy.ts";
import { getUpdaterCapabilities, type UpdaterCapabilities } from "../system.ts";
import {
  type ReleaseChannel,
  type UpdatePhase,
  checkHardwareSafety,
  classifyUpdaterError,
  getRetryDelayMs,
  loadAutoUpdateEnabled,
  loadPersistedCheckMeta,
  savePersistedCheckMeta,
} from "../updatePolicy.ts";
import { isTauri } from "../utils.ts";

export type { UpdatePhase, ReleaseChannel };
export { checkHardwareSafety };

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  date?: string;
}

export interface UpdateState {
  phase: UpdatePhase;
  info: UpdateInfo | null;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  errorMessage: string | null;
  channel: ReleaseChannel;
  lastChecked: number | null;
  lastCheckStatus: "ok" | "error" | null;
  lastCheckError: string | null;
  autoUpdateEnabled: boolean;
  applyOnExitRequested: boolean;
  capabilities: UpdaterCapabilities | null;
}

export interface UpdateServiceAdapters {
  check: (options: CheckOptions) => Promise<Update | null>;
  relaunch: () => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  inTauri: () => boolean;
}

const RELEASES_PAGE_URL = "https://github.com/harxhithc/flashcode/releases";

let testAdapters: Partial<UpdateServiceAdapters> | null = null;
let activeUpdate: Update | null = null;
let schedulerGeneration = 0;
let transientRetryAttempt = 0;
let retryTimeout: ReturnType<typeof setTimeout> | null = null;
let inFlightDownload: Promise<boolean> | null = null;
let inFlightCheck: Promise<Update | null> | null = null;
let inFlightCapabilities: Promise<UpdaterCapabilities | null> | null = null;

const persistedMeta = loadPersistedCheckMeta();

/** Singleton module-level update state signal shared across all components. */
export const [updateState, setUpdateState] = createSignal<UpdateState>({
  phase: "idle",
  info: null,
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  errorMessage: null,
  channel: "stable",
  lastChecked: persistedMeta.lastChecked,
  lastCheckStatus: persistedMeta.lastCheckStatus,
  lastCheckError: persistedMeta.lastCheckError,
  autoUpdateEnabled: loadAutoUpdateEnabled(),
  applyOnExitRequested: false,
  capabilities: null,
});

/** Installs fake updater/process adapters for unit tests. */
export function setUpdateServiceAdaptersForTests(
  adapters: Partial<UpdateServiceAdapters> | null
): void {
  testAdapters = adapters;
}

export function inDesktopRuntime(): boolean {
  return testAdapters?.inTauri ? testAdapters.inTauri() : isTauri();
}

export function relaunchAppAdapter(): Promise<void> {
  return testAdapters?.relaunch ? testAdapters.relaunch() : relaunch();
}

function checkForUpdateAdapter(options: CheckOptions): Promise<Update | null> {
  return testAdapters?.check ? testAdapters.check(options) : check(options);
}

function openExternalUrlAdapter(url: string): Promise<void> {
  return testAdapters?.openUrl ? testAdapters.openUrl(url) : openUrl(url);
}

export async function openReleasesPage(): Promise<void> {
  try {
    if (inDesktopRuntime()) {
      await openExternalUrlAdapter(RELEASES_PAGE_URL);
      return;
    }
  } catch (err: unknown) {
    logger.warn("updater", "failed to open releases page in system browser", err);
  }
  if (typeof window !== "undefined") {
    window.open(RELEASES_PAGE_URL, "_blank", "noopener,noreferrer");
  }
}

export function getActiveUpdate(): Update | null {
  return activeUpdate;
}

export async function closeActiveUpdate(): Promise<void> {
  if (activeUpdate) {
    const prev = activeUpdate;
    activeUpdate = null;
    try {
      await prev.close();
    } catch (err: unknown) {
      logger.debug("updater", "failed to close previous update handle", err);
    }
  }
}

export function getSchedulerGeneration(): number {
  return schedulerGeneration;
}

export function bumpSchedulerGeneration(): number {
  schedulerGeneration += 1;
  return schedulerGeneration;
}

export function setTransientRetryAttempt(attempt: number): void {
  transientRetryAttempt = attempt;
}

export function clearRetryTimer(): void {
  if (retryTimeout) {
    clearTimeout(retryTimeout);
    retryTimeout = null;
  }
}

function setRetryTimer(timer: ReturnType<typeof setTimeout>): void {
  clearRetryTimer();
  retryTimeout = timer;
}

function persistCheckMeta(
  checkedAt: number,
  status: "ok" | "error",
  errorMsg: string | null
): void {
  savePersistedCheckMeta({
    lastChecked: checkedAt,
    lastCheckStatus: status,
    lastCheckError: errorMsg,
  });
}

/**
 * Downloads and verifies the update package without forcing an immediate restart.
 * Deduplicates concurrent callers so manual and background triggers share progress.
 */
export async function downloadAndStageUpdate(): Promise<boolean> {
  const update = activeUpdate;
  if (!update) return false;
  if (inFlightDownload) return inFlightDownload;
  if (updateState().phase === "ready") return true;

  setUpdateState((s) => ({
    ...s,
    phase: "downloading",
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    errorMessage: null,
  }));

  let downloaded = 0;
  let total = 0;

  inFlightDownload = (async () => {
    try {
      await update.download(
        (event) => {
          switch (event.event) {
            case "Started":
              total = event.data.contentLength || 0;
              setUpdateState((s) => ({ ...s, totalBytes: total }));
              break;
            case "Progress": {
              downloaded += event.data.chunkLength;
              const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
              setUpdateState((s) => ({
                ...s,
                downloadedBytes: downloaded,
                progress: pct,
              }));
              break;
            }
            case "Finished":
              setUpdateState((s) => ({
                ...s,
                phase: "ready",
                progress: 100,
                downloadedBytes: total || downloaded,
              }));
              break;
          }
        },
        { timeout: 120000 }
      );

      setUpdateState((s) => ({
        ...s,
        phase: "ready",
        progress: 100,
        downloadedBytes: total || downloaded || s.downloadedBytes,
        errorMessage: null,
      }));
      return true;
    } catch (err: unknown) {
      const classified = classifyUpdaterError(err);
      console.error("[FlashCode Updater] Download failed:", err);
      setUpdateState((s) => ({
        ...s,
        phase: "error",
        errorMessage: classified.message,
      }));
      return false;
    } finally {
      inFlightDownload = null;
    }
  })();

  return inFlightDownload;
}

export async function ensureUpdaterCapabilities(): Promise<UpdaterCapabilities | null> {
  const existing = updateState().capabilities;
  if (existing) return existing;
  if (!inDesktopRuntime()) return null;

  if (!inFlightCapabilities) {
    inFlightCapabilities = (async () => {
      const caps = await getUpdaterCapabilities();
      if (caps) {
        setUpdateState((s) => ({ ...s, capabilities: caps }));
      }
      inFlightCapabilities = null;
      return caps;
    })();
  }
  return inFlightCapabilities;
}

/**
 * Checks for available updates with single-flight deduplication.
 * Preserves any already-downloaded staged update matching the remote version.
 */
export async function checkForUpdates(manual = false): Promise<Update | null> {
  if (!manual && !updateState().autoUpdateEnabled) {
    return null;
  }

  if (inDesktopRuntime()) {
    const policy = await refreshGovernancePolicy();
    if (policy.disableAutoUpdate || policy.airGappedMode) {
      if (manual) {
        setUpdateState((s) => ({
          ...s,
          phase: "error",
          errorMessage: policy.airGappedMode
            ? "Updates blocked: Enterprise Air-Gapped Mode is enabled."
            : "Updates disabled by administrator governance policy.",
        }));
      }
      return null;
    }
  }

  if (inFlightCheck) {
    return inFlightCheck;
  }

  if (updateState().phase === "installing") {
    return activeUpdate;
  }

  if (manual) {
    clearRetryTimer();
    transientRetryAttempt = 0;
    setUpdateState((s) => ({ ...s, phase: "checking", errorMessage: null }));
  }

  void ensureUpdaterCapabilities();

  inFlightCheck = (async () => {
    try {
      if (!inDesktopRuntime()) {
        const now = Date.now();
        const msg = "In-app auto-updater is available in the desktop app.";
        setUpdateState((s) => ({
          ...s,
          phase: manual ? "error" : "idle",
          errorMessage: manual ? msg : null,
          lastChecked: now,
          lastCheckStatus: manual ? "error" : s.lastCheckStatus,
          lastCheckError: manual ? msg : s.lastCheckError,
        }));
        return null;
      }

      const checkOptions: CheckOptions = { timeout: 20000 };
      const update = await checkForUpdateAdapter(checkOptions);
      const checkedAt = Date.now();

      if (update) {
        const current = updateState();
        const active = activeUpdate;
        if (
          (current.phase === "ready" || current.phase === "downloading") &&
          active &&
          active.version === update.version
        ) {
          try {
            await update.close();
          } catch (err: unknown) {
            logger.debug("updater", "failed to close superseded update handle", err);
          }
          persistCheckMeta(checkedAt, "ok", null);
          setUpdateState((s) => ({
            ...s,
            lastChecked: checkedAt,
            lastCheckStatus: "ok",
            lastCheckError: null,
            errorMessage: null,
          }));
          transientRetryAttempt = 0;
          return active;
        }

        await closeActiveUpdate();
        activeUpdate = update;
        transientRetryAttempt = 0;
        clearRetryTimer();
        persistCheckMeta(checkedAt, "ok", null);

        setUpdateState((s) => ({
          ...s,
          phase: "available",
          info: {
            version: update.version,
            currentVersion: update.currentVersion,
            notes: update.body || "A new release of FlashCode IDE is ready for installation.",
            ...(update.date !== undefined ? { date: update.date } : {}),
          },
          progress: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          errorMessage: null,
          applyOnExitRequested: false,
          lastChecked: checkedAt,
          lastCheckStatus: "ok",
          lastCheckError: null,
        }));

        if (!manual && updateState().autoUpdateEnabled) {
          void downloadAndStageUpdate();
        }

        return update;
      }

      await closeActiveUpdate();
      transientRetryAttempt = 0;
      clearRetryTimer();
      persistCheckMeta(checkedAt, "ok", null);

      setUpdateState((s) => ({
        ...s,
        phase: manual ? "uptodate" : "idle",
        info: null,
        errorMessage: null,
        applyOnExitRequested: false,
        lastChecked: checkedAt,
        lastCheckStatus: "ok",
        lastCheckError: null,
      }));
      return null;
    } catch (err) {
      const checkedAt = Date.now();
      const classified = classifyUpdaterError(err);
      logger.warn("updater", `Check failed: ${classified.message}`, err);
      persistCheckMeta(checkedAt, "error", classified.message);

      setUpdateState((s) => ({
        ...s,
        phase:
          s.phase === "ready" || s.phase === "downloading"
            ? s.phase
            : manual
              ? "error"
              : "idle",
        errorMessage: manual ? classified.message : s.errorMessage,
        lastChecked: checkedAt,
        lastCheckStatus: "error",
        lastCheckError: classified.message,
      }));

      if (!manual && classified.transient && updateState().autoUpdateEnabled) {
        const delayMs = getRetryDelayMs(transientRetryAttempt);
        if (delayMs !== null) {
          const gen = schedulerGeneration;
          transientRetryAttempt += 1;
          setRetryTimer(
            setTimeout(() => {
              if (gen === schedulerGeneration && updateState().autoUpdateEnabled) {
                void checkForUpdates(false);
              }
            }, delayMs)
          );
        }
      }

      return null;
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}
