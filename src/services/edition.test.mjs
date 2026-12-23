import test from "node:test";
import assert from "node:assert/strict";
import {
  COMMUNITY_EDITION,
  getBuildEdition,
  isFeatureEnabled,
  parseBuildEditionInfo,
  resetBuildEditionCacheForTests,
} from "./edition.ts";

test("parseBuildEditionInfo parses valid full and community payloads", () => {
  const full = parseBuildEditionInfo({
    edition: "full",
    proprietaryEnabled: true,
    features: ["agent_tools", "datasheet_rag", 123],
  });
  assert.equal(full.edition, "full");
  assert.equal(full.proprietaryEnabled, true);
  assert.deepEqual(full.features, ["agent_tools", "datasheet_rag"]);
  assert.equal(isFeatureEnabled(full, "agent_tools"), true);
  assert.equal(isFeatureEnabled(full, "unknown"), false);

  const community = parseBuildEditionInfo({
    edition: "community",
    proprietaryEnabled: false,
    features: [],
  });
  assert.deepEqual(community, COMMUNITY_EDITION);
  assert.equal(isFeatureEnabled(community, "agent_tools"), false);
});

test("parseBuildEditionInfo degrades malformed or spoofed payloads to community", () => {
  assert.deepEqual(parseBuildEditionInfo(null), COMMUNITY_EDITION);
  assert.deepEqual(parseBuildEditionInfo("invalid"), COMMUNITY_EDITION);

  const inconsistent = parseBuildEditionInfo({
    edition: "community",
    proprietaryEnabled: true,
    features: ["agent_tools"],
  });
  assert.equal(inconsistent.edition, "community");
  assert.equal(inconsistent.proprietaryEnabled, false);
  assert.equal(isFeatureEnabled(inconsistent, "agent_tools"), false);
});

test("getBuildEdition falls back to community outside Tauri runtime", async () => {
  resetBuildEditionCacheForTests();
  const edition = await getBuildEdition();
  assert.deepEqual(edition, COMMUNITY_EDITION);
});
