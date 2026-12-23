import assert from "node:assert/strict";
import test from "node:test";
import {
  clampConsolePanelHeight,
  computeConsoleViewport,
  nextUserScrolledUpState,
  sliceVisibleLogs,
} from "./consoleViewport.ts";
import { LogRingBuffer } from "./logBuffer.ts";

test("computeConsoleViewport handles empty logs and clamps bounds safely", () => {
  assert.deepEqual(computeConsoleViewport(0, 100, 300), {
    startIndex: 0,
    endIndex: 0,
    topSpacerHeight: 0,
    bottomSpacerHeight: 0,
    totalHeight: 0,
  });

  const negative = computeConsoleViewport(50, -200, 220, 22, 10);
  assert.equal(negative.startIndex, 0);
  assert.equal(negative.endIndex, 20);
  assert.equal(negative.topSpacerHeight, 0);
  assert.equal(negative.bottomSpacerHeight, 30 * 22);
  assert.equal(negative.totalHeight, 50 * 22);
});

test("computeConsoleViewport applies overscan and spacer math for mid/end scroll", () => {
  const mid = computeConsoleViewport(200, 440, 220, 22, 5);
  assert.equal(mid.startIndex, 15);
  assert.equal(mid.endIndex, 35);
  assert.equal(mid.topSpacerHeight, 15 * 22);
  assert.equal(mid.bottomSpacerHeight, 165 * 22);

  const end = computeConsoleViewport(40, 1000, 220, 22, 5);
  assert.equal(end.startIndex, 40);
  assert.equal(end.endIndex, 40);
  assert.equal(end.bottomSpacerHeight, 0);
});

test("sliceVisibleLogs returns indexed items clamped to array length", () => {
  const logs = ["a", "b", "c", "d"];
  assert.deepEqual(sliceVisibleLogs(logs, { startIndex: 1, endIndex: 10 }), [
    { index: 1, line: "b" },
    { index: 2, line: "c" },
    { index: 3, line: "d" },
  ]);

  const ring = new LogRingBuffer(3);
  ring.pushMany(["a", "b", "c", "d"]);
  assert.deepEqual(sliceVisibleLogs(ring, { startIndex: 1, endIndex: 10 }), [
    { index: 1, line: "c" },
    { index: 2, line: "d" },
  ]);
});

test("clampConsolePanelHeight clamps height within min and window reserve", () => {
  assert.equal(clampConsolePanelHeight(50, 800), 120);
  assert.equal(clampConsolePanelHeight(900, 800), 700);
  assert.equal(clampConsolePanelHeight(Number.NaN, 800), 120);
  assert.equal(clampConsolePanelHeight(320, 800), 320);
});

test("nextUserScrolledUpState pauses only on upward user scroll and resumes near bottom", () => {
  assert.equal(
    nextUserScrolledUpState({
      currentlyScrolledUp: false,
      isProgrammaticScroll: true,
      scrollTop: 50,
      prevScrollTop: 100,
      scrollHeight: 1000,
      clientHeight: 200,
    }),
    false
  );

  assert.equal(
    nextUserScrolledUpState({
      currentlyScrolledUp: false,
      isProgrammaticScroll: false,
      scrollTop: 200,
      prevScrollTop: 260,
      scrollHeight: 1000,
      clientHeight: 200,
    }),
    true
  );

  assert.equal(
    nextUserScrolledUpState({
      currentlyScrolledUp: true,
      isProgrammaticScroll: false,
      scrollTop: 790,
      prevScrollTop: 500,
      scrollHeight: 1000,
      clientHeight: 200,
    }),
    false
  );

  assert.equal(
    nextUserScrolledUpState({
      currentlyScrolledUp: false,
      isProgrammaticScroll: false,
      scrollTop: 400,
      prevScrollTop: 300,
      scrollHeight: 1200,
      clientHeight: 200,
    }),
    false
  );
});
