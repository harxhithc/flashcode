import assert from "node:assert/strict";
import test from "node:test";
import {
  UPLOAD_STOPPED_PREFIX,
  getActiveLibraryDownloadBlocker,
  isCancellationMessage,
  isUploadStoppedMessage,
  uploadSketch,
} from "./compiler.ts";
import { setIpcAdapterForTests } from "./ipc.ts";

test("isUploadStoppedMessage and isCancellationMessage classify terminal upload states", () => {
  assert.equal(
    isUploadStoppedMessage(`${UPLOAD_STOPPED_PREFIX} Board core 'esp32:esp32' is downloading.`),
    true
  );
  assert.equal(isUploadStoppedMessage(`  ${UPLOAD_STOPPED_PREFIX} paused`), true);
  assert.equal(isUploadStoppedMessage("[Upload Failed] Flashing tool exited."), false);

  assert.equal(isCancellationMessage("Operation cancelled by user."), true);
  assert.equal(isCancellationMessage("Request ABORTED"), true);
  assert.equal(isCancellationMessage("Timed out waiting for packet header"), false);
});

test("getActiveLibraryDownloadBlocker reports auto-installing or manual sketch library downloads", () => {
  assert.equal(getActiveLibraryDownloadBlocker("ArduinoJson", false, []), "ArduinoJson");
  assert.equal(
    getActiveLibraryDownloadBlocker(null, true, [{ suggested_library: "PubSubClient" }]),
    "PubSubClient"
  );
  assert.equal(
    getActiveLibraryDownloadBlocker(null, false, [{ suggested_library: "PubSubClient" }]),
    null
  );
  assert.equal(getActiveLibraryDownloadBlocker("   ", true, []), null);
});

test("uploadSketch forwards runId and cancels the matching upload run on abort", async () => {
  const prevWindow = globalThis.window;
  const calls = [];
  let resolveUpload;
  globalThis.window = {
    __TAURI_INTERNALS__: {},
    location: { search: "?window=win_2" },
  };
  setIpcAdapterForTests({
    async invoke(command, args) {
      calls.push({ command, args });
      if (command === "upload_sketch") {
        return await new Promise((resolve) => {
          resolveUpload = resolve;
        });
      }
      return true;
    },
    async listen() {
      return () => {};
    },
  });

  try {
    const controller = new AbortController();
    const pending = uploadSketch(
      "void setup(){} void loop(){}",
      "esp32:esp32:esp32cam",
      "/dev/ttyUSB0",
      undefined,
      undefined,
      undefined,
      controller.signal,
      undefined,
      undefined,
      "upload-test-42"
    );
    await new Promise((r) => setImmediate(r));
    controller.abort();
    await new Promise((r) => setImmediate(r));

    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.command, "upload_sketch");
    assert.equal(calls[0]?.args?.request?.runId, "upload-test-42");
    assert.equal(calls[0]?.args?.request?.windowLabel, "win_2");
    assert.equal(calls[1]?.command, "cancel_compile");
    assert.deepEqual(calls[1]?.args, {
      windowLabel: "win_2",
      runId: "upload-test-42",
    });

    resolveUpload({
      success: false,
      elapsed_ms: 0,
      stdout: "",
      stderr: "Upload cancelled.",
      ccache_used: false,
      cached_build: false,
    });
    const result = await pending;
    assert.equal(result.success, false);
  } finally {
    setIpcAdapterForTests(null);
    globalThis.window = prevWindow;
  }
});
