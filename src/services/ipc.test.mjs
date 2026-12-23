import test from "node:test";
import assert from "node:assert/strict";
import {
  AppClientError,
  getCurrentWindowLabel,
  invokeCommand,
  isTauri,
  listenEvent,
  setIpcAdapterForTests,
} from "./ipc.ts";
import { parseAppError } from "./errors.ts";

function restoreWindow(original) {
  if (original === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = original;
  }
}

test("parseAppError normalizes strings, serialized AppError, Error, and objects", () => {
  assert.deepEqual(parseAppError("plain failure"), { message: "plain failure" });
  assert.deepEqual(parseAppError('{"code":"PortLocked","message":"PORT_LOCKED:main"}'), {
    code: "PortLocked",
    message: "PORT_LOCKED:main",
  });
  assert.deepEqual(parseAppError(new Error("boom")), { message: "boom" });
  assert.deepEqual(parseAppError({ code: "CompileFailed", message: "syntax error" }), {
    code: "CompileFailed",
    message: "syntax error",
  });
  assert.deepEqual(parseAppError(null), { message: "Unknown error" });
});

test("invokeCommand routes through the injected adapter", async () => {
  const calls = [];
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      calls.push({ command, args });
      return { ok: true };
    },
    listen: async () => () => {},
  });
  const result = await invokeCommand("ping", { value: 1 });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [{ command: "ping", args: { value: 1 } }]);
  setIpcAdapterForTests(null);
});

test("invokeCommand normalizes adapter failures into AppClientError", async () => {
  setIpcAdapterForTests({
    invoke: async () => {
      throw '{"code":"PortLocked","message":"PORT_LOCKED:other"}';
    },
    listen: async () => () => {},
  });
  await assert.rejects(
    () => invokeCommand("start_serial_monitor"),
    (err) => {
      assert.ok(err instanceof AppClientError);
      assert.equal(err.code, "PortLocked");
      assert.equal(err.message, "PORT_LOCKED:other");
      return true;
    }
  );
  setIpcAdapterForTests(null);
});

test("listenEvent forwards payloads and returns an unlisten function", async () => {
  const seen = [];
  let unlistened = false;
  setIpcAdapterForTests({
    invoke: async () => null,
    listen: async (_event, handler) => {
      handler("payload-1");
      return () => {
        unlistened = true;
      };
    },
  });
  const unlisten = await listenEvent("serial-data", (payload) => seen.push(payload));
  assert.deepEqual(seen, ["payload-1"]);
  unlisten();
  assert.equal(unlistened, true);
  setIpcAdapterForTests(null);
});

test("isTauri reflects the __TAURI_INTERNALS__ marker", () => {
  const original = globalThis.window;
  try {
    delete globalThis.window;
    assert.equal(isTauri(), false);
    globalThis.window = {};
    assert.equal(isTauri(), false);
    globalThis.window = { __TAURI_INTERNALS__: {} };
    assert.equal(isTauri(), true);
  } finally {
    restoreWindow(original);
  }
});

test("getCurrentWindowLabel parses ?window= and falls back to main", () => {
  const original = globalThis.window;
  try {
    globalThis.window = { location: { search: "?window=sketch-2" } };
    assert.equal(getCurrentWindowLabel(), "sketch-2");
    globalThis.window = { location: { search: "" } };
    assert.equal(getCurrentWindowLabel(), "main");
    delete globalThis.window;
    assert.equal(getCurrentWindowLabel(), "main");
  } finally {
    restoreWindow(original);
  }
});
