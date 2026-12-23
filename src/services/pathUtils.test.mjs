import test from "node:test";
import assert from "node:assert/strict";
import {
  getBaseName,
  getDirName,
  isVirtualSketchPath,
  joinPath,
  normalizePathKey,
  normalizeSlashes,
  pathsEqual,
  stripExtension,
} from "./pathUtils.ts";

test("normalizeSlashes converts Windows separators", () => {
  assert.equal(normalizeSlashes("C:\\Users\\me\\Sketch\\main.ino"), "C:/Users/me/Sketch/main.ino");
  assert.equal(normalizeSlashes("already/posix"), "already/posix");
});

test("getDirName handles POSIX, Windows, and trailing separators", () => {
  assert.equal(getDirName("/home/me/Sketch/main.ino"), "/home/me/Sketch");
  assert.equal(getDirName("C:\\Users\\me\\Sketch\\main.ino"), "C:/Users/me/Sketch");
  assert.equal(getDirName("/home/me/Sketch/"), "/home/me");
  assert.equal(getDirName("main.ino"), "");
  assert.equal(getDirName(""), "");
});

test("getBaseName handles POSIX, Windows, and trailing separators", () => {
  assert.equal(getBaseName("/home/me/Sketch/main.ino"), "main.ino");
  assert.equal(getBaseName("C:\\Users\\me\\Sketch\\main.ino"), "main.ino");
  assert.equal(getBaseName("/home/me/Sketch/"), "Sketch");
  assert.equal(getBaseName("main.ino"), "main.ino");
  assert.equal(getBaseName(""), "");
});

test("joinPath normalizes separators and preserves leading slash", () => {
  assert.equal(joinPath("/home/me", "Sketch", "main.ino"), "/home/me/Sketch/main.ino");
  assert.equal(joinPath("C:\\Users\\me", "Sketch\\main.ino"), "C:/Users/me/Sketch/main.ino");
  assert.equal(joinPath("relative", "dir/", "/file.ino"), "relative/dir/file.ino");
  assert.equal(joinPath("", "", ""), "");
});

test("stripExtension removes only the final extension", () => {
  assert.equal(stripExtension("/home/me/Sketch/main.ino"), "/home/me/Sketch/main");
  assert.equal(stripExtension("C:\\Users\\me\\archive.tar.gz"), "C:\\Users\\me\\archive.tar");
  assert.equal(stripExtension("no-extension"), "no-extension");
  assert.equal(stripExtension("/home/me/.hidden"), "/home/me/.hidden");
});

test("isVirtualSketchPath identifies bundled builtin examples without matching disk paths", () => {
  assert.equal(isVirtualSketchPath("builtin/01.Basics/Blink"), true);
  assert.equal(isVirtualSketchPath("builtin\\02.Digital\\Button"), true);
  assert.equal(isVirtualSketchPath("builtin"), true);
  assert.equal(isVirtualSketchPath("/home/me/Arduino/Blink"), false);
  assert.equal(isVirtualSketchPath("C:\\Users\\me\\Arduino\\Blink"), false);
  assert.equal(isVirtualSketchPath(""), false);
});

test("normalizePathKey and pathsEqual strip Windows verbatim prefixes and support case folding", () => {
  assert.equal(normalizePathKey("\\\\?\\C:\\Users\\Dev\\Blink\\", true), "c:/users/dev/blink");
  assert.equal(pathsEqual("\\\\?\\C:\\Sk\\Main.ino", "c:/sk/main.ino", true), true);
  assert.equal(pathsEqual("/sk/Main.ino", "/sk/main.ino", false), false);
});
