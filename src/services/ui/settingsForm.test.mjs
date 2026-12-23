import assert from "node:assert/strict";
import test from "node:test";
import {
  formatLastCheckedLabel,
  getPlatformDisplayLabel,
  normalizeNumericSetting,
  normalizeOptionalText,
  shouldShowUpdateErrorBanner,
} from "./settingsForm.ts";

test("normalizeNumericSetting clamps values and falls back on blank or invalid strings", () => {
  assert.equal(normalizeNumericSetting("", 20, 5, 100), 20);
  assert.equal(normalizeNumericSetting("abc", 20, 5, 100), 20);
  assert.equal(normalizeNumericSetting("2", 20, 5, 100), 5);
  assert.equal(normalizeNumericSetting("250", 20, 5, 100), 100);
  assert.equal(normalizeNumericSetting("14.6", 20, 5, 100), 15);
  assert.equal(normalizeNumericSetting(42, 20, 5, 100), 42);
});

test("normalizeOptionalText trims and converts empty strings to null", () => {
  assert.equal(normalizeOptionalText(undefined), null);
  assert.equal(normalizeOptionalText(null), null);
  assert.equal(normalizeOptionalText("   "), null);
  assert.equal(normalizeOptionalText("  hello  "), "hello");
});

test("formatLastCheckedLabel and getPlatformDisplayLabel format display values", () => {
  const now = new Date("2026-12-19T12:00:00Z").getTime();
  assert.equal(formatLastCheckedLabel(null, now), "Never");
  assert.equal(formatLastCheckedLabel(now - 10_000, now), "Just now");
  assert.equal(formatLastCheckedLabel(now - 5 * 60_000, now), "5m ago");
  assert.notEqual(formatLastCheckedLabel(now - 2 * 3_600_000, now), "Never");

  assert.equal(getPlatformDisplayLabel(undefined), "Desktop");
  assert.equal(getPlatformDisplayLabel("Mozilla/5.0 (Windows NT 10.0)"), "Windows");
  assert.equal(getPlatformDisplayLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X)"), "macOS");
  assert.equal(getPlatformDisplayLabel("Mozilla/5.0 (X11; Linux x86_64)"), "Linux");
  assert.equal(
    getPlatformDisplayLabel("Mozilla/5.0 (Windows NT 10.0)", { os: "windows", arch: "x86_64" }),
    "Windows (x86_64)"
  );
  assert.equal(
    getPlatformDisplayLabel("Mozilla/5.0 (X11; Linux)", { os: "linux", arch: "aarch64" }),
    "Linux (aarch64)"
  );
});

test("shouldShowUpdateErrorBanner reflects modal, phase, and auto-update state", () => {
  assert.equal(
    shouldShowUpdateErrorBanner({
      isOpen: false,
      phase: "error",
      autoUpdateEnabled: true,
      lastCheckStatus: "error",
      lastCheckError: "net",
    }),
    false
  );
  assert.equal(
    shouldShowUpdateErrorBanner({
      isOpen: true,
      phase: "error",
      autoUpdateEnabled: false,
      lastCheckStatus: "idle",
      lastCheckError: null,
    }),
    true
  );
  assert.equal(
    shouldShowUpdateErrorBanner({
      isOpen: true,
      phase: "idle",
      autoUpdateEnabled: true,
      lastCheckStatus: "error",
      lastCheckError: "timeout",
    }),
    true
  );
  assert.equal(
    shouldShowUpdateErrorBanner({
      isOpen: true,
      phase: "idle",
      autoUpdateEnabled: false,
      lastCheckStatus: "error",
      lastCheckError: "timeout",
    }),
    false
  );
});
