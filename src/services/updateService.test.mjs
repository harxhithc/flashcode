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

function createFakeUpdate() {
  const state = { closed: false, downloaded: false, installed: false };
  return {
    state,
    version: "1.4.0",
    currentVersion: "1.3.0",
    body: "Release notes",
    date: "2026-02-01",
    async close() {
      state.closed = true;
    },
    async download(onEvent) {
      onEvent({ event: "Started", data: { contentLength: 10 } });
      onEvent({ event: "Progress", data: { chunkLength: 10 } });
      onEvent({ event: "Finished", data: {} });
      state.downloaded = true;
    },
    async install() {
      state.installed = true;
    },
  };
}

function installHarness(fakeUpdate) {
  const events = { relaunched: false, openedUrl: null };
  setUpdateServiceAdaptersForTests({
    inTauri: () => true,
    check: async () => fakeUpdate,
    relaunch: async () => {
      events.relaunched = true;
    },
    openUrl: async (url) => {
      events.openedUrl = url;
    },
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
    errorMessage: null,
    applyOnExitRequested: false,
  }));
}

test("manual check stages an available update and records metadata", async () => {
  resetUpdateState();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  const fakeUpdate = createFakeUpdate();
  const harness = installHarness(fakeUpdate);

  try {
    const found = await checkForUpdates(true);
    assert.equal(found, fakeUpdate);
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
  const fakeUpdate = createFakeUpdate();
  const harness = installHarness(fakeUpdate);
  setStorageForTests(createMemoryStorage());

  try {
    await checkForUpdates(true);
    assert.equal(await downloadAndStageUpdate(), true);
    assert.equal(fakeUpdate.state.downloaded, true);
    assert.equal(updateState().phase, "ready");

    const blocked = await applyUpdateAndRelaunch({ isCompiling: true });
    assert.equal(blocked, false);
    assert.equal(fakeUpdate.state.installed, false);
    assert.match(updateState().errorMessage ?? "", /compilation is active/i);

    const applied = await applyUpdateAndRelaunch({ isCompiling: false, isUploading: false });
    assert.equal(applied, true);
    assert.equal(fakeUpdate.state.installed, true);
    assert.equal(harness.events.relaunched, true);
  } finally {
    harness.restore();
    setStorageForTests(undefined);
  }
});

test("checkForUpdates reports uptodate when the updater returns null", async () => {
  resetUpdateState();
  setUpdateServiceAdaptersForTests({
    inTauri: () => true,
    check: async () => null,
    relaunch: async () => {},
    openUrl: async () => {},
  });
  setStorageForTests(createMemoryStorage());
  try {
    const found = await checkForUpdates(true);
    assert.equal(found, null);
    assert.equal(updateState().phase, "uptodate");
    assert.equal(updateState().info, null);
  } finally {
    setUpdateServiceAdaptersForTests(null);
    setStorageForTests(undefined);
  }
});
