import test from "node:test";
import assert from "node:assert/strict";
import { createSourceControlController } from "./sourceControlState.ts";

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStatus(dir, totalChanged) {
  return {
    gitAvailable: true,
    isRepo: true,
    branch: "main",
    hasUpstream: false,
    hasRemote: false,
    remoteUrl: null,
    ahead: 0,
    behind: 0,
    staged: [],
    modified: totalChanged > 0 ? [{ path: `${dir}/main.ino`, status: "M" }] : [],
    untracked: [],
    totalChanged,
  };
}

test("closing sketch or switching to virtual path synchronously clears stale repo state and stops watcher", async () => {
  const watchedCalls = [];
  const snapshots = [];

  const ctrl = createSourceControlController({
    windowLabel: "main",
    fetchRepoInfo: async (dir) => ({
      gitAvailable: true,
      isRepo: true,
      repoRoot: dir,
      branch: "main",
      hasGitignore: true,
      error: null,
    }),
    fetchStatus: async (dir) => makeStatus(dir, 2),
    fetchBranches: async () => [{ name: "main", isCurrent: true }],
    fetchCommitGraph: async () => [
      { hash: "abc1234", message: "init", author: "dev", relativeTime: "1m ago", refs: ["main"] },
    ],
    watchWorkspace: async (windowLabel, sketchDir) => {
      watchedCalls.push({ windowLabel, sketchDir });
      return { watching: Boolean(sketchDir), watchedDir: sketchDir || null, repoRoot: sketchDir || null };
    },
    onSnapshot: (s) => snapshots.push(s),
  });

  ctrl.setDrawerOpen(true);
  ctrl.setSketchDir("/home/dev/Arduino/SensorNode");
  await new Promise((r) => setTimeout(r, 20));

  const populated = ctrl.getSnapshot();
  assert.equal(populated.repoInfo?.isRepo, true);
  assert.equal(populated.changedCount, 2);
  assert.equal(populated.status?.modified.length, 1);
  assert.equal(populated.branches.length, 1);
  assert.equal(populated.graphCommits.length, 1);

  // Close sketch/folder -> must immediately clear every stale field and unwatch
  ctrl.setSketchDir("");
  const afterClose = ctrl.getSnapshot();
  assert.equal(afterClose.sketchDir, "");
  assert.equal(afterClose.repoInfo, null);
  assert.equal(afterClose.status, null);
  assert.deepEqual(afterClose.branches, []);
  assert.deepEqual(afterClose.graphCommits, []);
  assert.equal(afterClose.changedCount, 0);
  assert.equal(afterClose.isLoading, false);
  assert.deepEqual(watchedCalls.at(-1), { windowLabel: "main", sketchDir: "" });

  // Open a virtual built-in example -> must stay clean and not invoke git commands
  ctrl.setSketchDir("builtin/01.Basics/Blink");
  const afterVirtual = ctrl.getSnapshot();
  assert.equal(afterVirtual.isVirtual, true);
  assert.equal(afterVirtual.repoInfo, null);
  assert.equal(afterVirtual.changedCount, 0);

  ctrl.dispose();
});

test("late in-flight responses from a closed or previous folder are discarded by workspaceEpoch", async () => {
  const folderARepoDeferred = makeDeferred();

  const ctrl = createSourceControlController({
    windowLabel: "main",
    fetchRepoInfo: async (dir) => {
      if (dir === "/tmp/sketchA") {
        return folderARepoDeferred.promise;
      }
      return {
        gitAvailable: true,
        isRepo: true,
        repoRoot: dir,
        branch: "dev",
        hasGitignore: true,
        error: null,
      };
    },
    fetchStatus: async (dir) => makeStatus(dir, 1),
    fetchBranches: async () => [],
    fetchCommitGraph: async () => [],
    watchWorkspace: async () => ({ watching: false, watchedDir: null, repoRoot: null }),
    onSnapshot: () => {},
  });

  ctrl.setSketchDir("/tmp/sketchA");
  assert.equal(ctrl.getSnapshot().isLoading, true);

  // Close sketchA before its IPC returns
  ctrl.setSketchDir("");
  assert.equal(ctrl.getSnapshot().sketchDir, "");
  assert.equal(ctrl.getSnapshot().repoInfo, null);

  // Now resolve the stale sketchA response -> must be ignored!
  folderARepoDeferred.resolve({
    gitAvailable: true,
    isRepo: true,
    repoRoot: "/tmp/sketchA",
    branch: "main",
    hasGitignore: true,
    error: null,
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(ctrl.getSnapshot().sketchDir, "");
  assert.equal(ctrl.getSnapshot().repoInfo, null);
  assert.equal(ctrl.getSnapshot().status, null);
  assert.equal(ctrl.getSnapshot().changedCount, 0);

  ctrl.dispose();
});

test("git-workspace-changed events refresh only matching window and active workspace", async () => {
  let statusFetchCount = 0;
  let currentChanged = 0;

  const ctrl = createSourceControlController({
    windowLabel: "main",
    fetchRepoInfo: async (dir) => ({
      gitAvailable: true,
      isRepo: true,
      repoRoot: dir,
      branch: "main",
      hasGitignore: true,
      error: null,
    }),
    fetchStatus: async (dir) => {
      statusFetchCount += 1;
      return makeStatus(dir, currentChanged);
    },
    fetchBranches: async () => [],
    fetchCommitGraph: async () => [],
    watchWorkspace: async () => ({ watching: true, watchedDir: "/tmp/proj", repoRoot: "/tmp/proj" }),
    onSnapshot: () => {},
  });

  ctrl.setSketchDir("/tmp/proj");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(statusFetchCount, 1);
  assert.equal(ctrl.getSnapshot().changedCount, 0);

  // Event for a different window or unrelated directory is ignored
  currentChanged = 3;
  ctrl.handleWorkspaceEvent({
    windowLabel: "sketch-2",
    sketchDir: "/tmp/proj",
    repoRoot: "/tmp/proj",
    reason: "fs",
    seq: 1,
  });
  ctrl.handleWorkspaceEvent({
    windowLabel: "main",
    sketchDir: "/tmp/other",
    repoRoot: "/tmp/other",
    reason: "fs",
    seq: 2,
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(statusFetchCount, 1);

  // Matching event updates changedCount in real time
  ctrl.handleWorkspaceEvent({
    windowLabel: "main",
    sketchDir: "/tmp/proj",
    repoRoot: "/tmp/proj",
    reason: "fs",
    seq: 3,
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(statusFetchCount, 2);
  assert.equal(ctrl.getSnapshot().changedCount, 3);

  ctrl.dispose();
});
