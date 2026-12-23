import test from "node:test";
import assert from "node:assert/strict";
import {
  formatGitHubAccountLabel,
  isGitHubUserSession,
  loginWithGitHubToken,
  refreshGitHubSession,
} from "./githubAuth.ts";

test("isGitHubUserSession validates persisted session payloads strictly", () => {
  assert.equal(isGitHubUserSession(null), false);
  assert.equal(isGitHubUserSession({ authenticated: false, login: "octocat" }), false);
  assert.equal(
    isGitHubUserSession({
      authenticated: true,
      login: "octocat",
      name: "The Octocat",
      authMethod: "pat",
    }),
    true
  );
});

test("formatGitHubAccountLabel formats signed-in and signed-out states cleanly", () => {
  assert.equal(formatGitHubAccountLabel(null), "Not signed in");
  assert.equal(
    formatGitHubAccountLabel({
      authenticated: true,
      login: "octocat",
      name: "The Octocat",
      authMethod: "pat",
    }),
    "The Octocat (@octocat)"
  );
  assert.equal(
    formatGitHubAccountLabel({
      authenticated: true,
      login: "octocat",
      authMethod: "gh_cli",
    }),
    "@octocat"
  );
});

test("githubAuth rejects blank tokens and degrades gracefully outside Tauri", async () => {
  await assert.rejects(() => loginWithGitHubToken("   "), /Personal Access Token/);
  await assert.rejects(() => loginWithGitHubToken("ghp_123"), /Desktop/);
  const session = await refreshGitHubSession();
  assert.equal(session, null);
});
