import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyGitStatusEntry,
  countGitChanges,
  getGitFileExtColor,
  getGitStatusColor,
  getGitStatusLabel,
  getRepoDisplayName,
  getUnstagedFiles,
  splitGitFileName,
} from "./gitStatusModel.ts";

test("splitGitFileName and getRepoDisplayName handle POSIX and Windows paths", () => {
  assert.deepEqual(splitGitFileName("src/sensors/dht.cpp"), {
    name: "dht.cpp",
    dir: "src/sensors",
  });
  assert.equal(getRepoDisplayName("/home/dev/my_sketch/", ""), "my_sketch");
  assert.equal(getRepoDisplayName(null, "C:\\Projects\\blink\\"), "blink");
  assert.equal(getRepoDisplayName("", ""), "sketch");
});

test("status colors, labels, and grouping map porcelain codes consistently", () => {
  assert.equal(getGitStatusColor("?"), "text-[#73C991]");
  assert.equal(getGitStatusColor("A"), "text-[#73C991]");
  assert.equal(getGitStatusColor("D"), "text-[#F14C4C]");
  assert.equal(getGitStatusColor("M"), "text-[#E2C08D]");

  assert.equal(getGitStatusLabel("M"), "Modified");
  assert.equal(getGitStatusLabel("R"), "Renamed");
  assert.equal(getGitStatusLabel("??"), "Untracked");
  assert.equal(getGitStatusLabel("X"), "Changed");

  assert.equal(classifyGitStatusEntry("M", true), "staged");
  assert.equal(classifyGitStatusEntry("??", false), "untracked");
  assert.equal(classifyGitStatusEntry("M", false), "modified");
});

test("file extension colors and summary counts handle empty repos safely", () => {
  assert.equal(getGitFileExtColor("sketch.ino"), "text-accent-text");
  assert.equal(getGitFileExtColor("pins.h"), "text-[#A78BFA]");
  assert.equal(getGitFileExtColor("config.json"), "text-[#FBBF24]");
  assert.equal(getGitFileExtColor("README.md"), "text-text-muted");

  assert.deepEqual(getUnstagedFiles(null), []);
  assert.deepEqual(countGitChanges(null), { staged: 0, unstaged: 0, total: 0 });

  const summary = {
    branch: "main",
    ahead: 0,
    behind: 0,
    hasRemote: false,
    hasUpstream: false,
    remoteUrl: null,
    staged: [{ path: "a.ino", status: "M", staged: true }],
    modified: [{ path: "b.h", status: "M", staged: false }],
    untracked: [{ path: "c.cpp", status: "??", staged: false }],
  };
  assert.deepEqual(countGitChanges(summary), { staged: 1, unstaged: 2, total: 3 });
  assert.deepEqual(
    getUnstagedFiles(summary).map((f) => f.path),
    ["b.h", "c.cpp"]
  );
});
