import test from "node:test";
import assert from "node:assert/strict";
import {
  AutoSaveCoordinator,
  isAutoSaveEnabled,
  setAutoSaveEnabled,
} from "./autoSave.ts";

test("AutoSaveCoordinator debounces rapid edits and tracks monotonic revisions", async () => {
  const coord = new AutoSaveCoordinator(150);
  let flushCount = 0;
  let flushedRev = 0;

  coord.schedule("tab-1", "/tmp/sketch/main.ino", (rev) => {
    flushCount++;
    flushedRev = rev;
  });
  coord.schedule("tab-1", "/tmp/sketch/main.ino", (rev) => {
    flushCount++;
    flushedRev = rev;
  });

  // Simulate concurrent edit while timer is pending
  assert.equal(coord.getRevision("tab-1"), 2);

  await new Promise((r) => setTimeout(r, 210));
  assert.equal(flushCount, 1);
  assert.equal(flushedRev, 2);

  // If a newer edit happens while async write is in flight, revision mismatch is detected
  coord.bumpRevision("tab-1");
  assert.notEqual(coord.getRevision("tab-1"), flushedRev);
  coord.dispose();
});

test("AutoSaveCoordinator ignores untitled files without a disk path", async () => {
  const coord = new AutoSaveCoordinator(150);
  let called = false;
  coord.schedule("untitled-1", "", () => {
    called = true;
  });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(called, false);
  coord.dispose();
});

test("setAutoSaveEnabled updates reactive auto-save state", () => {
  const initial = isAutoSaveEnabled();
  setAutoSaveEnabled(true);
  assert.equal(isAutoSaveEnabled(), true);
  setAutoSaveEnabled(false);
  assert.equal(isAutoSaveEnabled(), false);
  setAutoSaveEnabled(initial);
});
