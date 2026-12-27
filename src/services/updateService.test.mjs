import test from "node:test";
import assert from "node:assert/strict";
import { setIpcAdapterForTests } from "./ipc.ts";
import { SETTINGS_KEYS, setStorageForTests } from "./settingsStore.ts";
import { createMemoryStorage } from "./ai/testHarness.mjs";

// Install the adapter before importing update modules so module-level hydration
// does not touch the process-wide storage.
setStorageForTests(createMemoryStorage());
const {
  checkForUpdates,
  downloadAndStageUpdate,
  setUpdateServiceAdaptersForTests,
  setUpdateState,
  updateState,
} = await import("./update/core.ts");
const { applyUpdateAndRelaunch } = await import("./update/lifecycle.ts");

function createFakeRelease() {
  return {
    version: "1.4.0",
    currentVersion: "1.3.0",
    body: "Release notes",
    date: "2026-02-01",
  };
}

function installHarness(fakeRelease, overrides = {}) {
  const events = { relaunched: false, openedUrl: null, installed: false, downloaded: false };
  setUpdateServiceAdaptersForTests({
    inTauri: () => true,
    check: async () => fakeRelease,
    download: async (version, onProgress) => {
      onProgress({
        version,
        phase: "downloading",
        downloadedBytes: 5,
        totalBytes: 10,
        attempt: 1,
        maxAttempts: 5,
        resumed: false,
      });
      onProgress({
        version,
        phase: "verifying",
        downloadedBytes: 10,
        totalBytes: 10,
        attempt: 1,
        maxAttempts: 5,
        resumed: false,
        detail: "Verifying Ed25519 signature and version...",
      });
      events.downloaded = true;
      return { version, downloadedBytes: 10, totalBytes: 10, cacheHit: false };
    },
    install: async () => {
      events.installed = true;
    },
    discard: async () => {},
    relaunch: async () => {
      events.relaunched = true;
    },
    openUrl: async (url) => {
      events.openedUrl = url;
    },
    ...overrides,
  });
  setIpcAdapterForTests({
    invoke: async (command) => {
      if (command === "get_governance_policy") {
        return {
          airGappedMode: false,
          disableAutoUpdate: false,
          allowedHosts: [],
          policySource: "default",
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });
  return {
    events,
    restore() {
      setUpdateServiceAdaptersForTests(null);
      setIpcAdapterForTests(null);
    },
  };
}

function resetUpdateState() {
  setUpdateState((s) => ({
    ...s,
    phase: "idle",
    info: null,
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    downloadAttempt: 0,
    downloadMaxAttempts: 0,
    statusDetail: null,
    errorMessage: null,
    errorCode: null,
    canRetryDownload: false,
    applyOnExitRequested: false,
  }));
}

test("manual check stages an available update and records metadata", async () => {
  resetUpdateState();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  const harness = installHarness(createFakeRelease());

  try {
    const found = await checkForUpdates(true);
    assert.equal(found?.version, "1.4.0");
    const state = updateState();
    assert.equal(state.phase, "available");
    assert.equal(state.info.version, "1.4.0");
    assert.equal(state.info.currentVersion, "1.3.0");
    assert.equal(state.lastCheckStatus, "ok");
    assert.equal(storage.getItem(SETTINGS_KEYS.UPDATE_LAST_STATUS), "ok");
  } finally {
    harness.restore();
    setStorageForTests(undefined);
  }
});

test("download, hardware gate, and apply update transitions are enforced", async () => {
  resetUpdateState();
  const harness = installHarness(createFakeRelease());
  setStorageForTests(createMemoryStorage());

  try {
    await checkForUpdates(true);
    assert.equal(await downloadAndStageUpdate(), true);
    assert.equal(harness.events.downloaded, true);
    assert.equal(updateState().phase, "ready");

    const blocked = await applyUpdateAndRelaunch({ isCompiling: true });
    assert.equal(blocked, false);
    assert.equal(harness.events.installed, false);
    assert.match(updateState().errorMessage ?? "", /compilation is active/i);

    const applied = await applyUpdateAndRelaunch({ isCompiling: false, isUploading: false });
    assert.equal(applied, true);
    assert.equal(harness.events.installed, true);
    assert.equal(harness.events.relaunched, true);
  } finally {
    harness.restore();
    setStorageForTests(undefined);
  }
});

test("checkForUpdates reports uptodate when the updater returns null", async () => {
  resetUpdateState();
  const harness = installHarness(null);
  setStorageForTests(createMemoryStorage());
  try {
    const found = await checkForUpdates(true);
    assert.equal(found, null);
    assert.equal(updateState().phase, "uptodate");
    assert.equal(updateState().info, null);
  } finally {
    harness.restore();
    setStorageForTests(undefined);
  }
});

test("transient download interruption preserves progress for resume while signature failure resets", async () => {
  resetUpdateState();
  setStorageForTests(createMemoryStorage());
  const transientHarness = installHarness(createFakeRelease(), {
    download: async (version, onProgress) => {
      onProgress({
        version,
        phase: "downloading",
        downloadedBytes: 40,
        totalBytes: 100,
        attempt: 2,
        maxAttempts: 5,
        resumed: true,
        detail: "Resuming interrupted download...",
      });
      throw new Error("Download stream interrupted: connection reset");
    },
  });

  try {
    await checkForUpdates(true);
    assert.equal(await downloadAndStageUpdate(), false);
    const afterDrop = updateState();
    assert.equal(afterDrop.phase, "error");
    assert.equal(afterDrop.errorCode, "network");
    assert.equal(afterDrop.canRetryDownload, true);
    assert.equal(afterDrop.downloadedBytes, 40);
    assert.equal(afterDrop.totalBytes, 100);
    assert.equal(afterDrop.info?.version, "1.4.0");
  } finally {
    transientHarness.restore();
  }

  resetUpdateState();
  const sigHarness = installHarness(createFakeRelease(), {
    download: async (version, onProgress) => {
      onProgress({
        version,
        phase: "verifying",
        downloadedBytes: 100,
        totalBytes: 100,
        attempt: 1,
        maxAttempts: 5,
        resumed: false,
      });
      throw new Error("The signature verification failed");
    },
  });

  try {
    await checkForUpdates(true);
    assert.equal(await downloadAndStageUpdate(), false);
    const afterSig = updateState();
    assert.equal(afterSig.phase, "error");
    assert.equal(afterSig.errorCode, "signature");
    assert.equal(afterSig.canRetryDownload, false);
    assert.equal(afterSig.downloadedBytes, 0);
    assert.equal(afterSig.progress, 0);
  } finally {
    sigHarness.restore();
    setStorageForTests(undefined);
  }
});

test("manual check failure does not clobber a verified ready update", async () => {
  resetUpdateState();
  setStorageForTests(createMemoryStorage());
  const harness = installHarness(createFakeRelease());
  try {
    await checkForUpdates(true);
    assert.equal(await downloadAndStageUpdate(), true);
    assert.equal(updateState().phase, "ready");

    setUpdateServiceAdaptersForTests({
      inTauri: () => true,
      check: async () => {
        throw new Error("Failed to reach update server: timed out");
      },
      install: async () => {},
      discard: async () => {},
      relaunch: async () => {},
      openUrl: async () => {},
    });

    await checkForUpdates(true);
    assert.equal(updateState().phase, "ready");
    assert.equal(updateState().lastCheckStatus, "error");
    assert.match(updateState().lastCheckError ?? "", /Offline|unreachable/i);
  } finally {
    harness.restore();
    setStorageForTests(undefined);
  }
});
