import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { createSignal } from "solid-js";
import { invokeCommand, listenEvent } from "../ipc.ts";
import { logger } from "../logger.ts";
import { refreshGovernancePolicy } from "../policy.ts";
import { getUpdaterCapabilities, type UpdaterCapabilities } from "../system.ts";
import {
  type ReleaseChannel,
  type UpdateErrorCode,
  type UpdatePhase,
  checkHardwareSafety,
  classifyUpdaterError,
  getRetryDelayMs,
  loadAutoUpdateEnabled,
  loadPersistedCheckMeta,
  savePersistedCheckMeta,
} from "../updatePolicy.ts";
import { isTauri } from "../utils.ts";

export type { UpdatePhase, UpdateErrorCode, ReleaseChannel };
export { checkHardwareSafety };

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  date?: string;
}

export interface UpdaterDownloadResult {
  version: string;
  downloadedBytes: number;
  totalBytes: number;
  cacheHit: boolean;
}

export interface UpdaterProgressEvent {
  version: string;
  phase: "downloading" | "verifying";
  downloadedBytes: number;
  totalBytes: number;
  attempt: number;
  maxAttempts: number;
  resumed: boolean;
  detail?: string | null;
}

export interface UpdateState {
  phase: UpdatePhase;
  info: UpdateInfo | null;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  downloadAttempt: number;
  downloadMaxAttempts: number;
  statusDetail: string | null;
  errorMessage: string | null;
  errorCode: UpdateErrorCode | null;
  canRetryDownload: boolean;
  channel: ReleaseChannel;
  lastChecked: number | null;
  lastCheckStatus: "ok" | "error" | null;
  lastCheckError: string | null;
  autoUpdateEnabled: boolean;
  applyOnExitRequested: boolean;
  capabilities: UpdaterCapabilities | null;
}

interface RawReleaseInfo {
  version: string;
  currentVersion: string;
  body: string;
  date?: string | null;
}

export interface UpdateServiceAdapters {
  check: (options?: { timeoutMs?: number }) => Promise<RawReleaseInfo | null>;
  download: (
    version: string,
    onProgress: (event: UpdaterProgressEvent) => void
  ) => Promise<UpdaterDownloadResult>;
  install: (restartAfterInstall: boolean) => Promise<void>;
  discard: () => Promise<void>;
  relaunch: () => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  inTauri: () => boolean;
}

const RELEASES_PAGE_URL = "https://github.com/harxhithc/flashcode/releases";
const CHECK_TIMEOUT_MS = 30_000;
const RESET_DOWNLOAD_FIELDS = {
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  downloadAttempt: 0,
  downloadMaxAttempts: 0,
  statusDetail: null,
  errorMessage: null,
  errorCode: null,
  canRetryDownload: false,
} as const;

let testAdapters: Partial<UpdateServiceAdapters> | null = null;
let hasActiveRelease = false;
let hasVerifiedStage = false;
let schedulerGeneration = 0;
let transientRetryAttempt = 0;
let retryTimeout: ReturnType<typeof setTimeout> | null = null;
let inFlightDownload: Promise<boolean> | null = null;
let inFlightCheck: Promise<UpdateInfo | null> | null = null;
let inFlightCapabilities: Promise<UpdaterCapabilities | null> | null = null;

const persistedMeta = loadPersistedCheckMeta();

/** Singleton module-level update state signal shared across all components. */
export const [updateState, setUpdateState] = createSignal<UpdateState>({
  phase: "idle",
  info: null,
  ...RESET_DOWNLOAD_FIELDS,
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
  if (!adapters) {
    hasActiveRelease = false;
    hasVerifiedStage = false;
  }
}

export function inDesktopRuntime(): boolean {
  return testAdapters?.inTauri ? testAdapters.inTauri() : isTauri();
}

export function relaunchAppAdapter(): Promise<void> {
  return testAdapters?.relaunch ? testAdapters.relaunch() : relaunch();
}

function openExternalUrlAdapter(url: string): Promise<void> {
  return testAdapters?.openUrl ? testAdapters.openUrl(url) : openUrl(url);
}

async function checkAdapter(timeoutMs: number): Promise<RawReleaseInfo | null> {
  if (testAdapters?.check) return testAdapters.check({ timeoutMs });
  return invokeCommand<RawReleaseInfo | null>("updater_check", { timeoutMs });
}

async function downloadAdapter(
  version: string,
  onProgress: (event: UpdaterProgressEvent) => void
): Promise<UpdaterDownloadResult> {
  if (testAdapters?.download) return testAdapters.download(version, onProgress);
  const unlisten = await listenEvent<UpdaterProgressEvent>("updater-progress", (evt) => {
    if (evt.version === version) onProgress(evt);
  });
  try {
    return await invokeCommand<UpdaterDownloadResult>("updater_download", { version });
  } finally {
    unlisten();
  }
}

export async function installStagedUpdate(restartAfterInstall: boolean): Promise<void> {
  if (testAdapters?.install) {
    await testAdapters.install(restartAfterInstall);
    return;
  }
  await invokeCommand<void>("updater_install", { restartAfterInstall });
}

export function hasStagedUpdateReady(): boolean {
  return hasActiveRelease && hasVerifiedStage;
}

export async function clearActiveUpdate(): Promise<void> {
  hasActiveRelease = false;
  hasVerifiedStage = false;
  try {
    if (testAdapters?.discard) {
      await testAdapters.discard();
    } else if (inDesktopRuntime()) {
      await invokeCommand<void>("updater_discard_staged");
    }
  } catch (err: unknown) {
    logger.debug("updater", "failed to discard staged update", err);
  }
}

export function clearStagedHandleOnly(): void {
  hasActiveRelease = false;
  hasVerifiedStage = false;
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

function computeProgress(downloaded: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.round((downloaded / total) * 100));
}

/**
 * Downloads, resumes, and verifies the active update package via Rust disk staging.
 * Transitions to `ready` only after Ed25519 signature and signed-version verification succeed.
 */
export async function downloadAndStageUpdate(): Promise<boolean> {
  const currentInfo = updateState().info;
  if (!hasActiveRelease || !currentInfo) return false;
  if (inFlightDownload) return inFlightDownload;
  if (updateState().phase === "ready" && hasVerifiedStage) return true;

  const targetVersion = currentInfo.version;
  setUpdateState((s) => ({
    ...s,
    phase: "downloading",
    statusDetail: s.downloadedBytes > 0 ? "Resuming previous download..." : null,
    errorMessage: null,
    errorCode: null,
    canRetryDownload: false,
  }));

  inFlightDownload = (async () => {
    try {
      const result = await downloadAdapter(targetVersion, (event) => {
        setUpdateState((s) => {
          if (s.info?.version !== targetVersion) return s;
          const total = event.totalBytes || s.totalBytes;
          const downloaded = Math.max(0, event.downloadedBytes);
          return {
            ...s,
            phase: event.phase === "verifying" ? "verifying" : "downloading",
            downloadedBytes: downloaded,
            totalBytes: total,
            progress: event.phase === "verifying" ? 100 : computeProgress(downloaded, total),
            downloadAttempt: event.attempt,
            downloadMaxAttempts: event.maxAttempts,
            statusDetail: event.detail ?? null,
          };
        });
      });

      hasVerifiedStage = true;
      setUpdateState((s) => ({
        ...s,
        phase: "ready",
        progress: 100,
        downloadedBytes: result.downloadedBytes || s.downloadedBytes,
        totalBytes: result.totalBytes || result.downloadedBytes || s.totalBytes,
        statusDetail: null,
        errorMessage: null,
        errorCode: null,
        canRetryDownload: false,
      }));
      return true;
    } catch (err: unknown) {
      hasVerifiedStage = false;
      const classified = classifyUpdaterError(err);
      const resetBytes = !classified.canRetryDownload;
      logger.error("updater", `Download failed (${classified.code}): ${classified.message}`, err);
      setUpdateState((s) => ({
        ...s,
        phase: "error",
        progress: resetBytes ? 0 : s.progress,
        downloadedBytes: resetBytes ? 0 : s.downloadedBytes,
        totalBytes: resetBytes ? 0 : s.totalBytes,
        statusDetail: null,
        errorMessage: classified.message,
        errorCode: classified.code,
        canRetryDownload: classified.canRetryDownload && Boolean(s.info),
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
 * Preserves any already-downloaded or active download matching the remote version.
 */
export async function checkForUpdates(manual = false): Promise<UpdateInfo | null> {
  if (!manual && !updateState().autoUpdateEnabled) {
    return null;
  }

  if (inDesktopRuntime()) {
    const policy = await refreshGovernancePolicy();
    if (policy.disableAutoUpdate || policy.airGappedMode) {
      if (manual) {
        const msg = policy.airGappedMode
          ? "Updates blocked: Enterprise Air-Gapped Mode is enabled."
          : "Updates disabled by administrator governance policy.";
        setUpdateState((s) => ({
          ...s,
          phase: "error",
          statusDetail: null,
          errorMessage: msg,
          errorCode: "policy",
          canRetryDownload: false,
        }));
      }
      return null;
    }
  }

  if (inFlightCheck) {
    return inFlightCheck;
  }

  if (updateState().phase === "installing") {
    return updateState().info;
  }

  if (manual) {
    clearRetryTimer();
    transientRetryAttempt = 0;
    setUpdateState((s) => {
      const keepActive =
        s.phase === "ready" || s.phase === "downloading" || s.phase === "verifying";
      return {
        ...s,
        phase: keepActive ? s.phase : "checking",
        statusDetail: keepActive ? s.statusDetail : null,
        errorMessage: null,
        errorCode: null,
      };
    });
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
          errorCode: manual ? "policy" : null,
          canRetryDownload: false,
          lastChecked: now,
          lastCheckStatus: manual ? "error" : s.lastCheckStatus,
          lastCheckError: manual ? msg : s.lastCheckError,
        }));
        return null;
      }

      const raw = await checkAdapter(CHECK_TIMEOUT_MS);
      const checkedAt = Date.now();

      if (raw) {
        const info: UpdateInfo = {
          version: raw.version,
          currentVersion: raw.currentVersion,
          notes: raw.body || "A new release of FlashCode IDE is ready for installation.",
          ...(raw.date ? { date: raw.date } : {}),
        };
        const current = updateState();
        const activeMatches =
          hasActiveRelease &&
          current.info?.version === info.version &&
          (current.phase === "ready" ||
            current.phase === "downloading" ||
            current.phase === "verifying");

        hasActiveRelease = true;
        transientRetryAttempt = 0;
        clearRetryTimer();
        persistCheckMeta(checkedAt, "ok", null);

        if (activeMatches) {
          setUpdateState((s) => ({
            ...s,
            lastChecked: checkedAt,
            lastCheckStatus: "ok",
            lastCheckError: null,
            errorMessage: null,
            errorCode: null,
          }));
          return current.info;
        }

        hasVerifiedStage = false;
        setUpdateState((s) => {
          const sameVersion = s.info?.version === info.version;
          return {
            ...s,
            phase: "available",
            info,
            ...RESET_DOWNLOAD_FIELDS,
            progress: sameVersion ? s.progress : 0,
            downloadedBytes: sameVersion ? s.downloadedBytes : 0,
            totalBytes: sameVersion ? s.totalBytes : 0,
            applyOnExitRequested: false,
            lastChecked: checkedAt,
            lastCheckStatus: "ok",
            lastCheckError: null,
          };
        });

        if (!manual && updateState().autoUpdateEnabled) {
          void downloadAndStageUpdate();
        }

        return info;
      }

      hasActiveRelease = false;
      hasVerifiedStage = false;
      transientRetryAttempt = 0;
      clearRetryTimer();
      persistCheckMeta(checkedAt, "ok", null);

      setUpdateState((s) => ({
        ...s,
        phase: manual ? "uptodate" : "idle",
        info: null,
        ...RESET_DOWNLOAD_FIELDS,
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

      setUpdateState((s) => {
        const keepActive =
          s.phase === "ready" || s.phase === "downloading" || s.phase === "verifying";
        return {
          ...s,
          phase: keepActive ? s.phase : manual ? "error" : "idle",
          statusDetail: keepActive ? s.statusDetail : null,
          errorMessage: manual ? classified.message : s.errorMessage,
          errorCode: manual ? classified.code : s.errorCode,
          canRetryDownload: keepActive ? false : Boolean(s.info && s.canRetryDownload),
          lastChecked: checkedAt,
          lastCheckStatus: "error",
          lastCheckError: classified.message,
        };
      });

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
