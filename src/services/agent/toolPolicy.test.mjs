// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MAX_AGENT_STEPS,
  MAX_AGENT_STEPS_CAP,
  clampMaxAgentSteps,
  getConfiguredAgentUntilResolved,
  getConfiguredMaxAgentSteps,
  CORE_DEFAULT_TOOLS,
  CORE_PREFLIGHT_REPAIR_TOOLS,
  CORE_SMALL_MODEL_TOOLS,
  selectAgentToolNames,
} from "./toolPolicy.ts";
import {
  SETTINGS_KEYS,
  setStorageForTests,
} from "../settingsStore.ts";

test("clampMaxAgentSteps bounds step limit between 1 and 100 with default 20", () => {
  assert.equal(DEFAULT_MAX_AGENT_STEPS, 20);
  assert.equal(MAX_AGENT_STEPS_CAP, 100);
  assert.equal(clampMaxAgentSteps(undefined), DEFAULT_MAX_AGENT_STEPS);
  assert.equal(clampMaxAgentSteps(NaN), DEFAULT_MAX_AGENT_STEPS);
  assert.equal(clampMaxAgentSteps(0), 1);
  assert.equal(clampMaxAgentSteps(-5), 1);
  assert.equal(clampMaxAgentSteps(10), 10);
  assert.equal(clampMaxAgentSteps(99), 99);
  assert.equal(clampMaxAgentSteps(150), MAX_AGENT_STEPS_CAP);
});

test("getConfiguredMaxAgentSteps honors Run Until Resolved toggle up to 100-step ceiling", () => {
  const backing = new Map();
  setStorageForTests({
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, v),
    removeItem: (k) => backing.delete(k),
  });
  try {
    backing.set(SETTINGS_KEYS.AGENT_MAX_STEPS, "15");
    assert.equal(getConfiguredAgentUntilResolved(), false);
    assert.equal(getConfiguredMaxAgentSteps(), 15);
    backing.set(SETTINGS_KEYS.AGENT_RUN_UNTIL_RESOLVED, "true");
    assert.equal(getConfiguredAgentUntilResolved(), true);
    assert.equal(getConfiguredMaxAgentSteps(), MAX_AGENT_STEPS_CAP);
  } finally {
    setStorageForTests(undefined);
  }
});

test("normalizeAutonomyMode maps legacy 3-mode values into review or auto", async () => {
  const { normalizeAutonomyMode } = await import("../attachments/limits.ts");
  assert.equal(normalizeAutonomyMode("plan_review"), "review");
  assert.equal(normalizeAutonomyMode("review"), "review");
  assert.equal(normalizeAutonomyMode(undefined), "review");
  assert.equal(normalizeAutonomyMode(null), "review");
  assert.equal(normalizeAutonomyMode("fast_apply"), "auto");
  assert.equal(normalizeAutonomyMode("autonomous"), "auto");
  assert.equal(normalizeAutonomyMode("auto"), "auto");
});

test("Phase 3 selectAgentToolNames defaults to focused 7-tool set and expands specialized tools on demand", () => {
  // Small model gets exact 5-tool core set regardless of attachments/serial
  const smallSet = selectAgentToolNames({
    smallModelMode: true,
    hasAttachments: true,
    hasActivePort: true,
    hasActiveBoard: true,
  });
  assert.equal(smallSet.length, 5);
  assert.deepEqual(smallSet, [...CORE_SMALL_MODEL_TOOLS]);

  // Default set is the exact 8 focused tools (including set_target_board)
  const focused = selectAgentToolNames({
    smallModelMode: false,
    hasAttachments: false,
    hasActivePort: true,
    hasActiveBoard: true,
  });
  assert.equal(focused.length, 8);
  assert.deepEqual(focused, [...CORE_DEFAULT_TOOLS]);
  assert.ok(!focused.includes("query_attachment_chunks"));
  assert.ok(!focused.includes("read_serial_snapshot"));
  assert.ok(!focused.includes("library_migration"));

  // Attachments add query_attachment_chunks without pulling in all 19 specialized tools
  const withAttachment = selectAgentToolNames({
    smallModelMode: false,
    hasAttachments: true,
    hasActivePort: false,
    hasActiveBoard: true,
  });
  assert.equal(withAttachment.length, 9);
  assert.ok(withAttachment.includes("query_attachment_chunks"));
  assert.ok(!withAttachment.includes("read_serial_snapshot"));

  // Serial context + includeSerial adds read_serial_snapshot
  const withSerial = selectAgentToolNames({
    smallModelMode: false,
    hasAttachments: false,
    hasActivePort: true,
    hasActiveBoard: true,
    includeSerial: true,
  });
  assert.equal(withSerial.length, 9);
  assert.ok(withSerial.includes("read_serial_snapshot"));

  // Specialized tools load on demand when includeSpecializedTools is true
  const full = selectAgentToolNames({
    smallModelMode: false,
    hasAttachments: true,
    hasActivePort: true,
    hasActiveBoard: true,
    includeSpecializedTools: true,
  });
  assert.ok(full.includes("query_attachment_chunks"));
  assert.ok(full.includes("read_serial_snapshot"));
  assert.ok(full.includes("library_examples"));
  assert.ok(full.includes("library_migration"));
  assert.ok(full.includes("set_target_board"));
  assert.equal(full.length, 19);

  const preflight = selectAgentToolNames({
    smallModelMode: false,
    isPreflightErrorFix: true,
  });
  assert.deepEqual(preflight, [...CORE_PREFLIGHT_REPAIR_TOOLS]);
  assert.equal(preflight.length, 5);

  const preflightSmall = selectAgentToolNames({
    smallModelMode: true,
    isPreflightErrorFix: true,
  });
  assert.deepEqual(preflightSmall, ["apply_patch", "compile_active_sketch", "read_file"]);
});
