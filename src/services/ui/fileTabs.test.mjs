import assert from "node:assert/strict";
import test from "node:test";
import {
  closeFileTab,
  closeSketchTabs,
  findMatchingAgentTabIndex,
  isOnlyBlankSketch,
  isUploadOwnerClosed,
  keepOnlyTab,
  mergeLoadedSketchTabs,
  pathMatchesTargets,
  syncActiveTabContent,
} from "./fileTabs.ts";

const DEFAULT_CODE = "void setup() {}\nvoid loop() {}\n";

const makeTab = (id, name, path, content = "", isDirty = false) => ({
  id,
  name,
  path,
  content,
  isDirty,
});

test("isOnlyBlankSketch and mergeLoadedSketchTabs preserve dirty tabs and dedupe paths", () => {
  const blank = makeTab("1", "sketch_1.ino", "", DEFAULT_CODE, false);
  assert.equal(isOnlyBlankSketch([blank], DEFAULT_CODE), true);
  assert.equal(isOnlyBlankSketch([{ ...blank, isDirty: true }], DEFAULT_CODE), false);

  const loaded = [
    makeTab("a", "blink.ino", "/sk/blink/blink.ino", "a"),
    makeTab("b", "helper.h", "/sk/blink/helper.h", "b"),
  ];
  assert.deepEqual(mergeLoadedSketchTabs([blank], loaded, DEFAULT_CODE), loaded);

  const dirtyOther = makeTab("x", "other.ino", "/sk/other/other.ino", "x", true);
  const dirtyOverlap = makeTab("y", "blink.ino", "/sk/blink/blink.ino", "old", true);
  const merged = mergeLoadedSketchTabs([dirtyOther, dirtyOverlap], loaded, DEFAULT_CODE);
  assert.deepEqual(
    merged.map((t) => t.id),
    ["x", "a", "b"]
  );
});

test("closeFileTab, closeSketchTabs, and keepOnlyTab enforce active tab fallback invariants", () => {
  const t1 = makeTab("1", "a.ino", "/sk1/a.ino");
  const t2 = makeTab("2", "b.h", "/sk1/b.h");
  const t3 = makeTab("3", "c.ino", "/sk2/c.ino");

  const c1 = closeFileTab([t1, t2, t3], "2", "2");
  assert.deepEqual(c1.remaining.map((t) => t.id), ["1", "3"]);
  assert.equal(c1.nextActive?.id, "3");

  const c2 = closeFileTab([t1, t2], "1", "2");
  assert.equal(c2.nextActive?.id, "1");

  const c3 = closeFileTab([t1], "1", "1");
  assert.deepEqual(c3, { remaining: [], nextActive: null });

  const s1 = closeSketchTabs([t1, t2, t3], "/sk1");
  assert.deepEqual(s1.remaining.map((t) => t.id), ["3"]);
  assert.equal(s1.nextActive?.id, "3");

  const s2 = closeSketchTabs([t1], "");
  assert.deepEqual(s2, { remaining: [], nextActive: null });

  assert.deepEqual(keepOnlyTab(t2), { remaining: [t2], nextActive: t2 });
});

test("syncActiveTabContent, findMatchingAgentTabIndex, and pathMatchesTargets match normalized paths", () => {
  const tabs = [
    makeTab("1", "main.ino", "C:\\sk\\main.ino", "old", false),
    makeTab("2", "config.h", "/sk/config.h", "cfg", false),
  ];

  const synced = syncActiveTabContent(tabs, "1", "new", true);
  assert.equal(synced[0]?.content, "new");
  assert.equal(synced[0]?.isDirty, true);
  assert.equal(synced[1]?.content, "cfg");

  assert.equal(findMatchingAgentTabIndex(tabs, "config.h"), 1);
  assert.equal(findMatchingAgentTabIndex(tabs, "/main.ino", "C:/sk/main.ino"), 0);
  assert.equal(findMatchingAgentTabIndex(tabs, "missing.cpp"), -1);

  assert.equal(pathMatchesTargets("/sk/main.ino", undefined), true);
  assert.equal(pathMatchesTargets("C:\\sk\\main.ino", ["sk/main.ino"]), true);
  assert.equal(pathMatchesTargets("/sk/other.ino", ["sk/main.ino"]), false);

  const winTabs = [makeTab("w1", "Main.ino", "C:\\Sketch\\Main.ino", "x", true)];
  const winLoaded = [makeTab("w2", "main.ino", "c:/sketch/main.ino", "y", false)];
  assert.deepEqual(
    mergeLoadedSketchTabs(winTabs, winLoaded, DEFAULT_CODE, true).map((t) => t.id),
    ["w2"]
  );
  assert.deepEqual(closeSketchTabs(winTabs, "c:/sketch", true).remaining, []);
});

test("isUploadOwnerClosed detects sketch closure across saved, scratch, sibling-prefix, and Windows paths", () => {
  const mainA = makeTab("a1", "a.ino", "/skA/a.ino");
  const helperA = makeTab("a2", "helper.h", "/skA/helper.h");
  const siblingPrefix = makeTab("ac", "x.ino", "/skA_copy/x.ino");
  const otherB = makeTab("b1", "b.ino", "/skB/b.ino");
  const scratch = makeTab("s1", "sketch_1.ino", "");

  assert.equal(isUploadOwnerClosed(null, []), false);
  assert.equal(isUploadOwnerClosed({ fileId: "a1", sketchDir: "/skA" }, []), true);
  assert.equal(isUploadOwnerClosed({ fileId: "a1", sketchDir: "/skA" }, [helperA, otherB]), false);
  assert.equal(isUploadOwnerClosed({ fileId: "a1", sketchDir: "/skA" }, [siblingPrefix, otherB]), true);

  assert.equal(isUploadOwnerClosed({ fileId: "s1", sketchDir: "" }, [otherB]), true);
  assert.equal(
    isUploadOwnerClosed({ fileId: "s1", sketchDir: "" }, [{ ...scratch, path: "/saved/s1.ino" }]),
    false
  );

  const winHelper = makeTab("wa2", "helper.h", "c:/SkA/helper.h");
  assert.equal(isUploadOwnerClosed({ fileId: "wa1", sketchDir: "C:\\skA" }, [winHelper], true), false);
  assert.equal(isUploadOwnerClosed({ fileId: "a1", sketchDir: "/skA" }, [mainA], false), false);
  assert.equal(isUploadOwnerClosed({ fileId: "wa1", sketchDir: "C:\\skA" }, [otherB], true), true);
});
