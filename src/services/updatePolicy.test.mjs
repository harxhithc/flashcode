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
  assert.equal(sigErr.code, "signature");
  assert.equal(sigErr.transient, false);
  assert.equal(sigErr.canRetryDownload, false);
  assert.match(sigErr.message, /Ed25519 signature/i);

  const verErr = classifyUpdaterError(
    new Error("The update was signed for version 0.1.0 but the update endpoint announced version 0.2.0")
  );
  assert.equal(verErr.code, "signed_version");
  assert.equal(verErr.transient, false);
  assert.equal(verErr.canRetryDownload, false);

  const truncErr = classifyUpdaterError(new Error("Downloaded update was truncated (10 of 100 bytes)."));
  assert.equal(truncErr.code, "integrity");
  assert.equal(truncErr.transient, true);
  assert.equal(truncErr.canRetryDownload, true);

  const offlineErr = classifyUpdaterError(new Error("error sending request: DNS failure"));
  assert.equal(offlineErr.code, "network");
  assert.equal(offlineErr.transient, true);
  assert.equal(offlineErr.canRetryDownload, true);
  assert.match(offlineErr.message, /Offline or update server unreachable/i);

  const httpErr = classifyUpdaterError(new Error("Update server returned HTTP 503 while checking manifest."));
  assert.equal(httpErr.code, "network");
  assert.match(httpErr.message, /HTTP 503/);

  const targetErr = classifyUpdaterError(new Error("the platform linux-x86_64 was not found in the response"));
  assert.equal(targetErr.code, "target_missing");
  assert.equal(targetErr.transient, false);

  const notFoundErr = classifyUpdaterError(new Error("HTTP 404 Not Found"));
  assert.equal(notFoundErr.code, "manifest_missing");
  assert.equal(notFoundErr.transient, true);
  assert.match(notFoundErr.message, /404/);

  const policyErr = classifyUpdaterError(new Error("Updates blocked: Enterprise Air-Gapped Mode is enabled."));
  assert.equal(policyErr.code, "policy");
  assert.equal(policyErr.transient, false);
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
