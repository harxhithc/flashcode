// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import {
  endPerfTimer,
  getPerfSnapshot,
  isPerfTraceEnabled,
  markPerf,
  recordAddLog,
  recordIpcEvent,
  recordRafScrollWrite,
  resetPerfTrace,
  setPerfTraceEnabled,
  startPerfTimer,
} from "./perfTrace.ts";

test("perfTrace is disabled by default and performs no-op writes", () => {
  resetPerfTrace();
  setPerfTraceEnabled(false);
  assert.equal(isPerfTraceEnabled(), false);

  const t0 = startPerfTimer();
  assert.equal(t0, 0);
  markPerf("ui.mount");
  endPerfTimer("ui.boards_loaded", t0);
  recordIpcEvent();
  recordAddLog(1.5, 42, 42);
  recordRafScrollWrite();

  assert.deepEqual(getPerfSnapshot(), {
    marks: {},
    durationsMs: {},
    ipcEvents: 0,
    addLogCalls: 0,
    addLogTotalMs: 0,
    logBufferSize: 0,
    arrayCopiesEst: 0,
    rAFScrollWrites: 0,
  });
});

test("perfTrace records marks, counters, and resets cleanly when enabled", () => {
  setPerfTraceEnabled(true);
  resetPerfTrace();
  assert.equal(isPerfTraceEnabled(), true);

  markPerf("ui.mount");
  const t0 = startPerfTimer();
  assert.ok(t0 >= 0);
  endPerfTimer("ui.session_restore", t0);
  recordIpcEvent();
  recordIpcEvent();
  recordAddLog(2.25, 10, 10);
  recordAddLog(0.75, 11, 11);
  recordRafScrollWrite();

  const snap = getPerfSnapshot();
  assert.equal(typeof snap.marks["ui.mount"], "number");
  assert.equal(typeof snap.durationsMs["ui.session_restore"], "number");
  assert.equal(snap.ipcEvents, 2);
  assert.equal(snap.addLogCalls, 2);
  assert.equal(snap.addLogTotalMs, 3);
  assert.equal(snap.logBufferSize, 11);
  assert.equal(snap.arrayCopiesEst, 21);
  assert.equal(snap.rAFScrollWrites, 1);

  const roundTrip = JSON.parse(JSON.stringify(snap));
  assert.deepEqual(roundTrip, snap);

  resetPerfTrace();
  assert.equal(getPerfSnapshot().ipcEvents, 0);
  assert.equal(Object.keys(getPerfSnapshot().marks).length, 0);
  setPerfTraceEnabled(false);
});
