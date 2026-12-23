import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_COMMIT_DIFF_CHARS,
  capStagedDiffForPrompt,
  cleanGeneratedCommitMessage,
  generateCommitMessage,
  gitCreateCheckpoint,
  gitFileDiff,
  gitRepoInfo,
  gitStatus,
  gitWatchWorkspace,
} from "./git.ts";

test("capStagedDiffForPrompt preserves short diffs and truncates diffs over 12KB", () => {
  const shortDiff = "diff --git a/main.ino b/main.ino\n+Serial.begin(115200);";
  assert.equal(capStagedDiffForPrompt(shortDiff), shortDiff);

  const hugeDiff = "a".repeat(MAX_COMMIT_DIFF_CHARS + 500);
  const capped = capStagedDiffForPrompt(hugeDiff);
  assert.ok(capped.length < hugeDiff.length);
  assert.match(capped, /diff truncated at 12288 chars/);
});

test("cleanGeneratedCommitMessage strips think tags, fences, and quotes", () => {
  const raw = `<think>analyzing diff...</think>
\`\`\`
"feat(sensor): add BME280 I2C retry logic"
\`\`\`
extra explanation line`;
  assert.equal(
    cleanGeneratedCommitMessage(raw),
    "feat(sensor): add BME280 I2C retry logic"
  );
});

test("generateCommitMessage validates empty diff and cleans AI output", async () => {
  const emptyRes = await generateCommitMessage("   ");
  assert.match(emptyRes.error || "", /Stage at least one file/);

  const okRes = await generateCommitMessage("diff --git a/a.ino b/a.ino\n+delay(10);", {
    askAi: async () => ({
      reply: "`fix(timing): stabilize sensor polling loop`",
    }),
  });
  assert.equal(okRes.message, "fix(timing): stabilize sensor polling loop");
});

test("git service wrappers degrade gracefully outside Tauri runtime", async () => {
  const info = await gitRepoInfo("/tmp/any_sketch");
  assert.equal(info.gitAvailable, false);
  assert.equal(info.isRepo, false);

  const st = await gitStatus("/tmp/any_sketch");
  assert.equal(st.isRepo, false);
  assert.equal(st.totalChanged, 0);

  const diff = await gitFileDiff("/tmp/any_sketch", "main.ino", false);
  assert.equal(diff, null);

  const cp = await gitCreateCheckpoint("/tmp/any_sketch", "pre-agent");
  assert.equal(cp, null);

  const watchStatus = await gitWatchWorkspace("main", "/tmp/any_sketch");
  assert.equal(watchStatus.watching, false);
  assert.equal(watchStatus.watchedDir, null);
});
