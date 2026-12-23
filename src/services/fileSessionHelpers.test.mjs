import test from "node:test";
import assert from "node:assert/strict";
import { setStorageForTests } from "./settingsStore.ts";
import {
  getWorkspaceSessionKey,
  loadRecentSketches,
  loadWorkspaceSession,
  persistRecentSketches,
  persistWorkspaceSession,
} from "../hooks/fileSessionHelpers.ts";
import { createMemoryStorage } from "./ai/testHarness.mjs";

function withWindow(search, fn) {
  const original = globalThis.window;
  globalThis.window = { location: { search } };
  try {
    return fn();
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
}

test("workspace session uses window-scoped keys", () => {
  withWindow("?window=sketch-42", () => {
    assert.equal(getWorkspaceSessionKey(), "flashcode_workspace_session_sketch-42");
  });
  withWindow("", () => {
    assert.equal(getWorkspaceSessionKey(), "flashcode_workspace_session");
  });
});

test("persists and loads a typed Hot Exit workspace session", () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  const files = [
    { id: "f1", name: "main.ino", path: "/tmp/Sketch/main.ino", content: "void setup(){}", isDirty: true },
    { id: "f2", name: "helper.h", path: "/tmp/Sketch/helper.h", content: "#pragma once", isDirty: false },
    { id: "f3", name: "scratch.ino", path: "", content: "void loop(){}", isDirty: false },
  ];
  persistWorkspaceSession(files, "f2", { activeTab: "editor", aiViewMode: "history" });

  const loaded = withWindow("", () => loadWorkspaceSession());
  assert.equal(loaded.version, 2);
  assert.equal(loaded.activeFileId, "f2");
  assert.equal(loaded.activeTab, "editor");
  assert.equal(loaded.aiViewMode, "history");
  assert.deepEqual(loaded.openFiles, [
    files[0],
    { ...files[1], content: "" },
    files[2],
  ]);
  setStorageForTests(undefined);
});

test("recovers legacy path-only sessions and ignores corrupt JSON", () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  withWindow("", () => {
    storage.setItem(
      "flashcode_workspace_session",
      JSON.stringify({
        openFilePaths: ["C:\\Users\\me\\Blink\\Blink.ino", "/tmp/Sketch/helper.h"],
        activeFilePath: "C:\\Users\\me\\Blink\\Blink.ino",
      })
    );
    const legacy = loadWorkspaceSession();
    assert.equal(legacy.version, 1);
    assert.deepEqual(
      legacy.openFiles.map((file) => file.name),
      ["Blink.ino", "helper.h"]
    );
    assert.equal(legacy.activeFileId, "C:\\Users\\me\\Blink\\Blink.ino");

    storage.setItem("flashcode_workspace_session", "{not-json");
    assert.equal(loadWorkspaceSession(), null);
  });
  setStorageForTests(undefined);
});

test("persists and loads recent sketches with a strict guard", () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  persistRecentSketches([
    { name: "Blink", path: "/tmp/Blink/Blink.ino", openedAt: 1 },
    { name: "Bad", path: 42 },
  ]);
  const recent = loadRecentSketches();
  assert.deepEqual(recent, []);
  setStorageForTests(undefined);
});
