// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPlannerPlan,
  extractPlannerDiagnostics,
  formatPlannerPlan,
  isMultiFileCreationGoal,
  verifyAgentPatch,
} from "./agentSubagents.ts";
import { PLAN_MODE_TOOL_NAMES, selectAgentToolNames } from "./agent/toolPolicy.ts";
import { createToolResult, runLoopWithDefaults } from "./agent/testUtils.mjs";

test("extractPlannerDiagnostics parses file:line error lines and deduplicates", () => {
  const text = [
    "## 1. Exact Diagnostics",
    "radio.cpp:12:5: error: no matching function for call to 'SX1278::begin(int)'",
    "radio.cpp:12:5: error: no matching function for call to 'SX1278::begin(int)'",
    "sensor.cpp:40:1: warning: unused variable 'x'",
  ].join("\n");

  const diagnostics = extractPlannerDiagnostics(text);
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics[0], {
    file: "radio.cpp",
    line: 12,
    message: "no matching function for call to 'SX1278::begin(int)'",
  });
  assert.equal(diagnostics[1]?.file, "sensor.cpp");
});

test("buildPlannerPlan orders multi-file work and surfaces migration risks", () => {
  const diagnostics = extractPlannerDiagnostics(
    [
      "radio.cpp:12:5: error: no matching function for call to 'SX1278::begin(int)'",
      "sensor.cpp:40:1: error: 'class SX1278' has no member named 'setPacketReceivedAction'",
    ].join("\n")
  );

  const plan = buildPlannerPlan({
    diagnostics,
    activeFileName: "radio.cpp",
    workspaceFiles: ["radio.cpp", "sensor.cpp"],
  });

  assert.equal(plan.multiFile, true);
  assert.deepEqual(plan.files, ["radio.cpp", "sensor.cpp"]);
  assert.ok(plan.steps[0]?.includes("Multi-file migration"));
  assert.ok(plan.steps.some((step) => step.includes("radio.cpp") && step.includes("line 12")));
  assert.ok(plan.steps.some((step) => step.includes("sensor.cpp")));
  assert.ok(plan.risks.some((risk) => risk.toLowerCase().includes("api signature changed")));
  assert.ok(plan.risks.some((risk) => risk.toLowerCase().includes("removed")));

  const formatted = formatPlannerPlan(plan);
  assert.ok(formatted.includes("## Deterministic Plan"));
  assert.ok(formatted.includes("sensor.cpp"));
});

test("verifyAgentPatch passes a compiled auto-mode patch and fails an uncompiled one", () => {
  const passed = verifyAgentPatch({
    metrics: { filesChanged: ["radio.cpp"], compileState: "passed", diagnostics: [] },
    autonomyMode: "auto",
    pendingDiffCount: 0,
  });
  assert.equal(passed.passed, true);
  assert.ok(passed.summary.startsWith("Passed"));

  const failed = verifyAgentPatch({
    metrics: {
      filesChanged: ["radio.cpp"],
      compileState: "failed",
      diagnostics: ["radio.cpp:12: error: boom"],
    },
    autonomyMode: "auto",
    pendingDiffCount: 0,
  });
  assert.equal(failed.passed, false);
  assert.ok(failed.summary.includes("Failed"));
});

test("verifyAgentPatch defers compile checks for staged review diffs", () => {
  const verdict = verifyAgentPatch({
    metrics: { filesChanged: ["radio.cpp"], compileState: "not_run", diagnostics: [] },
    autonomyMode: "review",
    pendingDiffCount: 1,
  });
  assert.equal(verdict.passed, true);
  assert.ok(verdict.summary.toLowerCase().includes("staged"));
});

test("Plan mode exposes only read-only tools plus compile", () => {
  const planTools = selectAgentToolNames({
    autonomyMode: "plan",
    hasAttachments: true,
    hasActivePort: true,
    hasActiveBoard: true,
  });
  assert.ok(planTools.includes("read_file"));
  assert.ok(planTools.includes("compile_active_sketch"));
  assert.ok(planTools.includes("get_compile_diagnostics"));
  assert.ok(!planTools.includes("apply_patch"));
  assert.ok(!planTools.includes("propose_file_edit"));
  assert.ok(!planTools.includes("search_and_install_library"));
  for (const tool of planTools) {
    assert.ok(PLAN_MODE_TOOL_NAMES.includes(tool), `${tool} is not plan-safe`);
  }

  const buildTools = selectAgentToolNames({ autonomyMode: "auto" });
  assert.ok(buildTools.includes("apply_patch"));
  assert.ok(buildTools.includes("search_and_install_library"));
});

test("Plan mode rejects a file-mutating tool call without executing it", async () => {
  let turn = 0;
  const allowedToolSets = [];
  const toolRuns = [];
  const capturedSystemMessages = [];

  const result = await runLoopWithDefaults(
    {
      userGoal: [
        "Fix the RadioLib migration.",
        "## 1. Exact Diagnostics",
        "radio.cpp:12:5: error: no matching function for call to 'SX1278::begin(int)'",
        "Wiring.cpp:40:1: error: 'class SX1278' has no member named 'setPacketReceivedAction'",
      ].join("\n"),
      sketchDir: "/tmp/flashcode-plan-mode",
      autonomyMode: "plan",
    },
    {
      callModel: async (messages, _signal, _preferred, allowedTools) => {
        if (capturedSystemMessages.length === 0) {
          capturedSystemMessages.push(messages.find((m) => m.role === "system")?.content ?? "");
        }
        allowedToolSets.push(allowedTools);
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "p1",
                name: "apply_patch",
                arguments: { path: "radio.cpp", edits: [] },
              },
            ],
          };
        }
        return { ok: true, reply: "Plan: patch radio.cpp and Wiring.cpp, then compile." };
      },
      runTool: async (name) => {
        toolRuns.push(name);
        return createToolResult(name);
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(toolRuns.length, 0, "plan mode must not execute mutating tools");
  assert.ok(allowedToolSets[0]?.includes("read_file"));
  assert.ok(!allowedToolSets[0]?.includes("apply_patch"));
  assert.ok(
    result.steps.some((step) => step.title.includes("Blocked in Plan mode")),
    "expected the plan-mode rejection to be recorded"
  );
  // Multi-file diagnostics inject the deterministic planner briefing.
  assert.ok(capturedSystemMessages[0]?.includes("## Deterministic Plan"));
  assert.ok(capturedSystemMessages[0]?.includes("Wiring.cpp"));
});

test("isMultiFileCreationGoal and buildPlannerPlan handle multi-file refactoring requests", () => {
  assert.equal(
    isMultiFileCreationGoal(
      "create a simple code that has 2 multiple files, like one main and other some funtions in it, like code refactoring"
    ),
    true
  );
  assert.equal(
    isMultiFileCreationGoal("i mean two different files in same sketch folder"),
    true
  );
  assert.equal(isMultiFileCreationGoal("change LED pin to GPIO 4"), false);

  const plan = buildPlannerPlan({
    userGoal: "create 2 separate files in same sketch folder with utils.h and utils.cpp",
    activeFileName: "blink_demo.ino",
    workspaceFiles: ["blink_demo.ino"],
  });
  assert.equal(plan.multiFile, true);
  assert.ok(plan.steps.some((s) => s.includes("Keep blink_demo.ino as the sole .ino entry point")));
  assert.ok(plan.steps.some((s) => s.includes("propose_file_edit")));
  assert.ok(plan.risks.some((r) => r.includes("#include <Arduino.h>")));
});
