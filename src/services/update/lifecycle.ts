import { getCurrentWindow } from "@tauri-apps/api/window";
import { exit } from "@tauri-apps/plugin-process";
import { logger } from "../logger.ts";
import {
  AUTO_CHECK_INTERVAL_MS,
  INITIAL_BOOT_CHECK_DELAY_MS,
  checkHardwareSafety,
  saveAutoUpdateEnabled,
  shouldInstallOnClose,
} from "../updatePolicy.ts";
import { getErrorMessage } from "../utils.ts";
import {
  bumpSchedulerGeneration,
  checkForUpdates,
  clearRetryTimer,
  clearStagedHandleOnly,
  ensureUpdaterCapabilities,
  getSchedulerGeneration,
  hasStagedUpdateReady,
  installStagedUpdate,
  relaunchAppAdapter,
  setTransientRetryAttempt,
  setUpdateState,
  updateState,
} from "./core.ts";

let closeInstallInProgress = false;
let activeSchedulerCleanup: (() => void) | null = null;

/**
 * Installs the verified staged update and relaunches FlashCode.
 * Keeps staged bytes intact on recoverable failure (e.g. polkit cancellation) so retry is instant.
 */
export async function applyUpdateAndRelaunch(options?: {
  isCompiling?: boolean;
  isUploading?: boolean;
}): Promise<boolean> {
  const safety = checkHardwareSafety(Boolean(options?.isCompiling), Boolean(options?.isUploading));
  if (!safety.safe) {
    setUpdateState((s) => ({
      ...s,
      errorMessage: safety.reason || "Cannot restart during an active hardware operation.",
    }));
    return false;
  }

  if (!hasStagedUpdateReady()) {
    setUpdateState((s) => ({
      ...s,
      phase: "error",
      errorMessage: "No verified update package is currently staged. Check for updates again.",
      errorCode: "integrity",
      canRetryDownload: Boolean(s.info),
    }));
    return false;
  }

  setUpdateState((s) => ({ ...s, phase: "installing", errorMessage: null, errorCode: null }));

  try {
    await installStagedUpdate(true);
    clearStagedHandleOnly();
    await relaunchAppAdapter();
    return true;
  } catch (err: unknown) {
    const raw = getErrorMessage(err);
    logger.error("updater", "Install/relaunch failed", err);
    const caps = updateState().capabilities;
    const hint = caps?.requiresElevation
      ? "Package installation did not complete (administrator authorization canceled or failed). Click Restart & Update to retry without re-downloading."
      : `Failed to install update: ${raw || "unknown error"}`;

    setUpdateState((s) => ({
      ...s,
      phase: hasStagedUpdateReady() ? "ready" : "error",
      errorMessage: hint,
      errorCode: "install",
    }));
    return false;
  }
}

/**
 * Explicitly marks a ready update to install when the user closes FlashCode.
 */
export function requestApplyOnExit(): void {
  setUpdateState((s) => ({ ...s, applyOnExitRequested: true }));
}

/**
 * Installs a staged update cleanly during window close without relaunching.
 * Returns true when this function handled closing/exiting the window.
 */
export async function handleWindowCloseForUpdate(options: {
  preventDefault: () => void;
  isCompiling: boolean;
  isUploading: boolean;
}): Promise<boolean> {
  if (closeInstallInProgress) {
    options.preventDefault();
    return true;
  }

  const caps = await ensureUpdaterCapabilities();
  const state = updateState();
  const decision = shouldInstallOnClose({
    phase: state.phase,
    hasActiveUpdate: hasStagedUpdateReady(),
    isDevBuild: caps?.isDevBuild ?? false,
    supportsSilentExitInstall: caps?.supportsSilentExitInstall ?? false,
    applyOnExitRequested: state.applyOnExitRequested,
    isCompiling: options.isCompiling,
    isUploading: options.isUploading,
  });

  if (!decision.install) {
    return false;
  }

  options.preventDefault();
  closeInstallInProgress = true;
  setUpdateState((s) => ({ ...s, phase: "installing", errorMessage: null, errorCode: null }));

  const win = getCurrentWindow();
  if (decision.hideWindowDuringInstall) {
    await win.hide().catch((err: unknown) => {
      logger.debug("updater", "failed to hide window during install", err);
    });
  }

  try {
    await installStagedUpdate(false);
    clearStagedHandleOnly();
  } catch (err) {
    logger.warn("updater", "Close-time install did not complete", err);
  } finally {
    closeInstallInProgress = false;
    try {
      await win.destroy();
    } catch (err: unknown) {
      logger.debug("updater", "failed to destroy window, exiting process", err);
      await exit(0).catch((exitErr: unknown) => {
        logger.error("updater", "process exit failed", exitErr);
      });
    }
  }

  return true;
}

/**
 * Toggles automatic background updates.
 */
export function setAutoUpdateEnabled(enabled: boolean): void {
  saveAutoUpdateEnabled(enabled);
  setUpdateState((s) => ({ ...s, autoUpdateEnabled: enabled }));

  if (!enabled) {
    activeSchedulerCleanup?.();
    activeSchedulerCleanup = null;
  } else {
    initAutoUpdateSchedule();
  }
}

export function isAutoUpdateEnabled(): boolean {
  return updateState().autoUpdateEnabled;
}

/**
 * Starts the idempotent background update scheduler:
 * - Immediate capability probe + fast initial check (1.2s)
 * - Periodic 4h checks
 * - Network reconnection recovery ("online" event)
 */
export function initAutoUpdateSchedule(
  intervalHours = AUTO_CHECK_INTERVAL_MS / 3600000
): () => void {
  activeSchedulerCleanup?.();

  const gen = bumpSchedulerGeneration();
  setTransientRetryAttempt(0);

  void ensureUpdaterCapabilities();

  const initialTimeout = setTimeout(() => {
    if (gen === getSchedulerGeneration()) {
      void checkForUpdates(false);
    }
  }, INITIAL_BOOT_CHECK_DELAY_MS);

  const pollTimer = setInterval(() => {
    if (gen === getSchedulerGeneration()) {
      void checkForUpdates(false);
    }
  }, intervalHours * 60 * 60 * 1000);

  const handleOnline = () => {
    if (gen !== getSchedulerGeneration()) return;
    if (
      updateState().autoUpdateEnabled &&
      updateState().phase !== "ready" &&
      updateState().phase !== "downloading" &&
      updateState().phase !== "verifying"
    ) {
      setTransientRetryAttempt(0);
      void checkForUpdates(false);
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("online", handleOnline);
  }

  const cleanup = () => {
    if (getSchedulerGeneration() === gen) {
      bumpSchedulerGeneration();
    }
    clearTimeout(initialTimeout);
    clearInterval(pollTimer);
    clearRetryTimer();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", handleOnline);
    }
    if (activeSchedulerCleanup === cleanup) {
      activeSchedulerCleanup = null;
    }
  };

  activeSchedulerCleanup = cleanup;
  return cleanup;
}
