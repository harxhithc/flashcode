import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_CHECK_INTERVAL_MS,
  INITIAL_BOOT_CHECK_DELAY_MS,
  RETRY_BACKOFF_DELAYS_MS,
  checkHardwareSafety,
  classifyUpdaterError,
  getRetryDelayMs,
  loadAutoUpdateEnabled,
  loadPersistedCheckMeta,
  saveAutoUpdateEnabled,
  savePersistedCheckMeta,
  shouldInstallOnClose,
} from "./updatePolicy.ts";
import { createMemoryStorage } from "./ai/testHarness.mjs";

test("scheduler uses responsive boot delay and bounded backoff sequence", () => {
  assert.equal(INITIAL_BOOT_CHECK_DELAY_MS, 1200);
  assert.equal(AUTO_CHECK_INTERVAL_MS, 4 * 60 * 60 * 1000);
  assert.deepEqual(RETRY_BACKOFF_DELAYS_MS, [15_000, 60_000, 300_000]);
  assert.equal(getRetryDelayMs(0), 15_000);
  assert.equal(getRetryDelayMs(1), 60_000);
  assert.equal(getRetryDelayMs(2), 300_000);
  assert.equal(getRetryDelayMs(3), null);
  assert.equal(getRetryDelayMs(-1), null);
});

test("persists and hydrates check timestamps, status, and errors across restarts", () => {
  const storage = createMemoryStorage();
  assert.deepEqual(loadPersistedCheckMeta(storage), {
    lastChecked: null,
    lastCheckError: null,
    lastCheckStatus: null,
  });

  savePersistedCheckMeta(
    {
      lastChecked: 1796050000000,
      lastCheckStatus: "error",
      lastCheckError: "Offline or update server unreachable.",
    },
    storage
  );
  assert.deepEqual(loadPersistedCheckMeta(storage), {
    lastChecked: 1796050000000,
    lastCheckStatus: "error",
    lastCheckError: "Offline or update server unreachable.",
  });

  savePersistedCheckMeta(
    {
      lastChecked: 1796051000000,
      lastCheckStatus: "ok",
      lastCheckError: null,
    },
    storage
  );
  assert.deepEqual(loadPersistedCheckMeta(storage), {
    lastChecked: 1796051000000,
    lastCheckStatus: "ok",
    lastCheckError: null,
  });

  assert.equal(loadAutoUpdateEnabled(storage), true);
  saveAutoUpdateEnabled(false, storage);
  assert.equal(loadAutoUpdateEnabled(storage), false);
  saveAutoUpdateEnabled(true, storage);
  assert.equal(loadAutoUpdateEnabled(storage), true);
});

test("classifies transient network vs non-transient cryptographic errors", () => {
  const sigErr = classifyUpdaterError(new Error("Invalid minisign signature"));
  assert.equal(sigErr.transient, false);
  assert.match(sigErr.message, /Ed25519 signature/i);

  const offlineErr = classifyUpdaterError(new Error("error sending request: DNS failure"));
  assert.equal(offlineErr.transient, true);
  assert.match(offlineErr.message, /Offline or update server unreachable/i);

  const notFoundErr = classifyUpdaterError(new Error("HTTP 404 Not Found"));
  assert.equal(notFoundErr.transient, true);
  assert.match(notFoundErr.message, /404/);
});

test("enforces hardware safety interlock during compile and upload", () => {
  assert.equal(checkHardwareSafety(false, false).safe, true);
  assert.equal(checkHardwareSafety(true, false).safe, false);
  assert.equal(checkHardwareSafety(false, true).safe, false);
});

test("gating for close-time install respects bundle elevation, explicit exit opt-in, dev builds, and hardware locks", () => {
  // Seamless AppImage/NSIS installs automatically on close without hiding failure
  assert.deepEqual(
    shouldInstallOnClose({
      phase: "ready",
      hasActiveUpdate: true,
      isDevBuild: false,
      supportsSilentExitInstall: true,
      applyOnExitRequested: false,
      isCompiling: false,
      isUploading: false,
    }),
    { install: true, hideWindowDuringInstall: true }
  );

  // Elevated .deb must NOT surprise user with pkexec on close unless explicitly armed
  assert.deepEqual(
    shouldInstallOnClose({
      phase: "ready",
      hasActiveUpdate: true,
      isDevBuild: false,
      supportsSilentExitInstall: false,
      applyOnExitRequested: false,
      isCompiling: false,
      isUploading: false,
    }),
    { install: false, hideWindowDuringInstall: false }
  );

  // Elevated .deb explicitly armed via Install on Exit keeps window visible during pkexec prompt
  assert.deepEqual(
    shouldInstallOnClose({
      phase: "ready",
      hasActiveUpdate: true,
      isDevBuild: false,
      supportsSilentExitInstall: false,
      applyOnExitRequested: true,
      isCompiling: false,
      isUploading: false,
    }),
    { install: true, hideWindowDuringInstall: false }
  );

  // Dev builds and active hardware operations are always blocked from close-time install
  assert.equal(
    shouldInstallOnClose({
      phase: "ready",
      hasActiveUpdate: true,
      isDevBuild: true,
      supportsSilentExitInstall: true,
      applyOnExitRequested: true,
      isCompiling: false,
      isUploading: false,
    }).install,
    false
  );

  const uploadingBlocked = shouldInstallOnClose({
    phase: "ready",
    hasActiveUpdate: true,
    isDevBuild: false,
    supportsSilentExitInstall: true,
    applyOnExitRequested: true,
    isCompiling: false,
    isUploading: true,
  });
  assert.equal(uploadingBlocked.install, false);
  assert.ok(uploadingBlocked.blockedReason);
});
