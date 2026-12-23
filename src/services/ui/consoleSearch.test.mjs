import assert from "node:assert/strict";
import test from "node:test";
import {
  clearConsoleLineColorCache,
  countConsoleMatches,
  filterConsoleLogs,
  getConsoleLineColor,
  splitByMatch,
} from "./consoleSearch.ts";
import { LogRingBuffer } from "./logBuffer.ts";

test("splitByMatch handles empty query, multiple case-insensitive matches, and no match", () => {
  assert.deepEqual(splitByMatch("Hello World", ""), [{ text: "Hello World", isMatch: false }]);
  assert.deepEqual(splitByMatch("Error: error in ERROR", "error"), [
    { text: "Error", isMatch: true },
    { text: ": ", isMatch: false },
    { text: "error", isMatch: true },
    { text: " in ", isMatch: false },
    { text: "ERROR", isMatch: true },
  ]);
  assert.deepEqual(splitByMatch("Clean build", "warn"), [{ text: "Clean build", isMatch: false }]);
});

test("filterConsoleLogs and countConsoleMatches strip ANSI codes and honor filter mode", () => {
  const logs = [
    "\u001b[31mError:\u001b[0m missing header",
    "Compiling sketch.ino",
    "\u001b[33mWarning:\u001b[0m unused var errorCount",
  ];

  assert.equal(countConsoleMatches(logs, ""), 0);
  assert.equal(countConsoleMatches(logs, "ERROR"), 2);
  assert.equal(countConsoleMatches(logs, "does-not-exist"), 0);

  assert.equal(filterConsoleLogs(logs, "error", false).length, 3);
  assert.deepEqual(filterConsoleLogs(logs, "error", true), [logs[0], logs[2]]);
  assert.equal(filterConsoleLogs(logs, "   ", true).length, 3);

  const ring = new LogRingBuffer(10);
  ring.pushMany(logs);
  assert.equal(countConsoleMatches(ring, "ERROR"), 2);
  assert.equal(filterConsoleLogs(ring, "error", false), ring);
  assert.deepEqual(filterConsoleLogs(ring, "error", true), [logs[0], logs[2]]);
});

test("getConsoleLineColor classifies severity prefixes and caches results", () => {
  clearConsoleLineColorCache();
  assert.equal(getConsoleLineColor("fatal error: foo.h: No such file"), "text-[#F87171] font-semibold");
  assert.equal(getConsoleLineColor("warning: unused variable"), "text-[#FBBF24]");
  assert.equal(getConsoleLineColor("[Success] Upload finished"), "text-[#34D399]");
  assert.equal(getConsoleLineColor("[Compiler] Running build"), "text-accent-text");
  assert.equal(getConsoleLineColor("[Serial] Connected"), "text-[#38F9D7]");
  assert.equal(getConsoleLineColor("[TX] ping"), "text-[#38BDF8] font-medium");
  assert.equal(getConsoleLineColor("plain output"), "text-text-muted");

  // Fill beyond 2,000 entries to exercise FIFO eviction without throwing or clearing hot entries.
  for (let i = 0; i < 2005; i++) {
    assert.equal(getConsoleLineColor(`row ${i}`), "text-text-muted");
  }
  assert.equal(getConsoleLineColor("warning: still classifies"), "text-[#FBBF24]");
});
