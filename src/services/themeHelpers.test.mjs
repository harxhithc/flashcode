import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THEME_MODE,
  getMonacoThemeName,
  isThemeMode,
  parseThemeMode,
  resolveThemeMode,
} from "./themeHelpers.ts";

test("parseThemeMode validates and normalizes stored values", () => {
  assert.equal(parseThemeMode("dark"), "dark");
  assert.equal(parseThemeMode("light"), "light");
  assert.equal(parseThemeMode("system"), "system");
  assert.equal(parseThemeMode("  LIGHT "), "light");
  assert.equal(parseThemeMode("invalid"), DEFAULT_THEME_MODE);
  assert.equal(parseThemeMode(""), DEFAULT_THEME_MODE);
  assert.equal(parseThemeMode(null), DEFAULT_THEME_MODE);
  assert.equal(parseThemeMode(undefined), DEFAULT_THEME_MODE);
});

test("isThemeMode acts as a strict type guard", () => {
  assert.equal(isThemeMode("dark"), true);
  assert.equal(isThemeMode("light"), true);
  assert.equal(isThemeMode("system"), true);
  assert.equal(isThemeMode("auto"), false);
  assert.equal(isThemeMode(123), false);
});

test("resolveThemeMode resolves explicit and system modes", () => {
  assert.equal(resolveThemeMode("dark", false), "dark");
  assert.equal(resolveThemeMode("dark", true), "dark");
  assert.equal(resolveThemeMode("light", false), "light");
  assert.equal(resolveThemeMode("light", true), "light");
  assert.equal(resolveThemeMode("system", true), "dark");
  assert.equal(resolveThemeMode("system", false), "light");
});

test("getMonacoThemeName maps resolved theme to Monaco theme id", () => {
  assert.equal(getMonacoThemeName("dark"), "flashcode-dark");
  assert.equal(getMonacoThemeName("light"), "flashcode-light");
});
