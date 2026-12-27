import assert from "node:assert/strict";
import test from "node:test";
import { buildConsoleCopyText, copyTextToClipboard } from "./clipboard.ts";

function makeFakeDoc({ execResult, throwExec = false }) {
  const events = [];
  const prevRange = { kind: "saved-range" };
  const activeEl = {
    isConnected: true,
    focus(opts) {
      events.push({ event: "restore-focus", opts });
    },
  };
  const textarea = {
    value: "",
    tabIndex: 0,
    style: {},
    attrs: {},
    setAttribute(name, val) {
      this.attrs[name] = val;
    },
    focus(opts) {
      events.push({ event: "textarea-focus", opts });
    },
    select() {
      events.push({ event: "select" });
    },
    setSelectionRange(start, end) {
      events.push({ event: "range", start, end });
    },
    remove() {
      events.push({ event: "remove" });
    },
  };
  const selection = {
    rangeCount: 1,
    getRangeAt() {
      return { cloneRange: () => prevRange };
    },
    removeAllRanges() {
      events.push({ event: "clear-selection" });
    },
    addRange(r) {
      events.push({ event: "restore-range", r });
    },
  };
  const doc = {
    body: {
      appendChild(node) {
        events.push({ event: "append", node });
      },
    },
    activeElement: activeEl,
    createElement(tag) {
      assert.equal(tag, "textarea");
      return textarea;
    },
    getSelection() {
      return selection;
    },
    execCommand(cmd) {
      events.push({ event: "execCommand", cmd });
      if (throwExec) throw new Error("exec denied");
      return execResult;
    },
  };
  return { doc, textarea, events, prevRange };
}

test("buildConsoleCopyText honors hex mode, filtered view, and ANSI stripping", () => {
  const hex = buildConsoleCopyText({
    serialDisplayMode: "hex",
    hexDumpLines: ["0000: 41 42  |AB|"],
    allLogs: () => {
      throw new Error("must not read text logs in hex mode");
    },
    filteredLogs: ["ignored"],
  });
  assert.equal(hex, "0000: 41 42  |AB|");

  const filtered = buildConsoleCopyText({
    serialDisplayMode: "text",
    hexDumpLines: [],
    allLogs: () => ["info", "\x1b[31merror\x1b[0m"],
    filteredLogs: ["\x1b[31merror\x1b[0m"],
  });
  assert.equal(filtered, "error");

  const full = buildConsoleCopyText({
    serialDisplayMode: "text",
    hexDumpLines: [],
    allLogs: () => ["\x1b[32mok\x1b[0m", "line2"],
    filteredLogs: null,
  });
  assert.equal(full, "ok\nline2");
});

test("copyTextToClipboard returns empty without touching clipboard APIs", async () => {
  const res = await copyTextToClipboard("", {
    doc: {
      createElement() {
        throw new Error("must not touch DOM on empty copy");
      },
    },
    nav: {
      clipboard: {
        async writeText() {
          throw new Error("must not write empty string");
        },
      },
    },
  });
  assert.deepEqual(res, { ok: false, reason: "empty" });
});

test("copyTextToClipboard runs sync execCommand first, normalizes CRLF, and restores selection/focus", async () => {
  const { doc, textarea, events, prevRange } = makeFakeDoc({ execResult: true });
  let apiCalled = false;
  const res = await copyTextToClipboard("a\r\nb\rc", {
    doc,
    nav: {
      clipboard: {
        async writeText() {
          apiCalled = true;
        },
      },
    },
  });
  assert.deepEqual(res, { ok: true, method: "execCommand" });
  assert.equal(apiCalled, false);
  assert.equal(textarea.value, "a\nb\nc");
  assert.equal(textarea.style.userSelect, "text");
  assert.equal(textarea.style.webkitUserSelect, "text");
  assert.equal(textarea.attrs["aria-hidden"], "true");
  assert.ok(events.some((e) => e.event === "range" && e.start === 0 && e.end === 5));
  assert.ok(events.some((e) => e.event === "remove"));
  assert.ok(events.some((e) => e.event === "restore-range" && e.r === prevRange));
  assert.ok(events.some((e) => e.event === "restore-focus" && e.opts?.preventScroll === true));
});

test("copyTextToClipboard falls back to navigator.clipboard.writeText and reports failure cleanly", async () => {
  const { doc } = makeFakeDoc({ execResult: false });
  let written = "";
  const okRes = await copyTextToClipboard("hello", {
    doc,
    nav: {
      clipboard: {
        async writeText(text) {
          written = text;
        },
      },
    },
  });
  assert.deepEqual(okRes, { ok: true, method: "clipboard-api" });
  assert.equal(written, "hello");

  const denied = new Error("NotAllowedError");
  const throwRt = makeFakeDoc({ execResult: false, throwExec: true });
  const failRes = await copyTextToClipboard("hello", {
    doc: throwRt.doc,
    nav: {
      clipboard: {
        async writeText() {
          throw denied;
        },
      },
    },
  });
  assert.deepEqual(failRes, { ok: false, reason: "failed", error: denied });
  assert.ok(throwRt.events.some((e) => e.event === "remove"));

  const unavailable = await copyTextToClipboard("hello", { doc: null, nav: null });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.reason, "failed");
});
