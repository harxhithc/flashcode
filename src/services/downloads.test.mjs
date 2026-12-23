import test from "node:test";
import assert from "node:assert/strict";
import {
  countActionableDownloads,
  formatBytes,
  partitionDownloads,
} from "./downloads.ts";

test("formatBytes formats byte counts cleanly across units", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(-5), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(10 * 1024 * 1024), "10.0 MB");
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), "2.5 GB");
});

test("partitionDownloads separates actionable jobs from cached archives", () => {
  const items = [
    {
      id: "core:esp32:esp32",
      kind: "core",
      target: "esp32:esp32",
      status: "paused",
      progressPct: 45,
      message: "Paused",
      bytesOnDisk: 120,
      resumable: true,
    },
    {
      id: "lib:lvgl",
      kind: "library",
      target: "lvgl",
      status: "downloading",
      progressPct: 12,
      message: "Downloading",
      bytesOnDisk: 0,
      resumable: true,
    },
    {
      id: "staged:packages:esp32-core-4.0.0.zip",
      kind: "staged",
      target: "esp32-core-4.0.0.zip",
      status: "cached",
      progressPct: 100,
      message: "Cached archive",
      bytesOnDisk: 600,
      resumable: false,
    },
  ];

  const { actionable, cached } = partitionDownloads(items);
  assert.equal(actionable.length, 2);
  assert.equal(cached.length, 1);
  assert.equal(cached[0]?.id, "staged:packages:esp32-core-4.0.0.zip");
  assert.equal(countActionableDownloads(items), 2);
});
