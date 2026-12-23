// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";

test("runAutonomousAgentLoop enforces hardware safety and library approval guardrails", async () => {
  let turn = 0;
  let installedCalled = false;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Install library and upload",
      autoApproveLibraries: false,
    },
    {
      requestHardwareApproval: async () => false,
      requestLibraryApproval: async () => true,
      callModel: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              { id: "hw1", name: "upload_sketch", arguments: {} },
              {
                id: "lib1",
                name: "search_and_install_library",
                arguments: { library_name: "ArduinoJson" },
              },
            ],
          };
        }
        return { ok: true, reply: "Library installed; upload skipped per user." };
      },
      runTool: async (toolName, args) => {
        if (toolName === "upload_sketch") {
          throw new Error("upload_sketch must never execute when denied");
        }
        if (toolName === "search_and_install_library") {
          if (args.confirmed) {
            installedCalled = true;
            return {
              toolName,
              success: true,
              output: { status: "installed", libraryName: "ArduinoJson" },
              elapsedMs: 50,
            };
          }
          return {
            toolName,
            success: true,
            output: {
              status: "approval_required",
              matches: [{ name: "ArduinoJson", latestVersion: "7.0.0" }],
            },
            elapsedMs: 15,
          };
        }
        return { toolName, success: false, output: {}, elapsedMs: 1 };
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(result.steps[0].status, "denied");
  assert.equal(result.steps[1].status, "success");
  assert.equal(installedCalled, true);
});

test("runAutonomousAgentLoop degrades gracefully in browser fallback mode and respects policy", async () => {
  const browserRes = await runLoopWithDefaults(
    { userGoal: "Test" },
    { isTauriRuntime: () => false }
  );
  assert.equal(browserRes.status, "fallback_unavailable");

  const policyRes = await runLoopWithDefaults(
    { userGoal: "Test" },
    {
      callModel: async () => ({
        ok: false,
        blockedByPolicy: true,
        error: "Blocked by Enterprise Air-Gapped Policy",
      }),
    }
  );
  assert.equal(policyRes.status, "blocked_by_policy");
});

test("runAutonomousAgentLoop creates a pre-agent Git checkpoint before the first edit", async () => {
  let checkpointCalls = 0;
  let turn = 0;

  const res = await runLoopWithDefaults(
    {
      userGoal: "Refactor sensor",
      sketchDir: "/tmp/git_sketch",
    },
    {
      createCheckpoint: async () => {
        checkpointCalls++;
        return "cp_12345";
      },
      callModel: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "e1",
                name: "propose_file_edit",
                arguments: { path: "a.ino", new_content: "// 1", summary: "edit 1" },
              },
              {
                id: "e2",
                name: "propose_file_edit",
                arguments: { path: "b.ino", new_content: "// 2", summary: "edit 2" },
              },
            ],
          };
        }
        return { ok: true, reply: "Updated both files." };
      },
      runTool: async (toolName, args) => ({
        toolName,
        success: true,
        elapsedMs: 5,
        output: {
          path: args.path,
          newContent: args.new_content,
          originalContent: "",
          summary: args.summary,
          applied: true,
        },
      }),
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(checkpointCalls, 1);
  assert.equal(res.checkpointId, "cp_12345");
});

test("runAutonomousAgentLoop skips duplicate lookup calls and reports no_progress", async () => {
  let calls = 0;
  let toolRuns = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Find SX1278::begin",
      maxSteps: 20,
    },
    {
      callModel: async () => {
        calls++;
        return {
          ok: true,
          toolCalls: [
            { id: `c${calls}`, name: "find_symbol", arguments: { symbol: "SX1278::begin" } },
          ],
        };
      },
      runTool: async (toolName) => {
        toolRuns++;
        return createToolResult(toolName, { matches: [] });
      },
    }
  );

  assert.equal(result.status, "no_progress");
  assert.equal(toolRuns, 1, "the duplicate lookup should not be executed again");
  assert.ok(result.finalReply.includes("consecutive"));
  assert.ok(result.steps.some((s) => s.error === "Duplicate tool call skipped."));
});

test("parallel execution runs non-duplicate read-only tools concurrently and preserves step order", async () => {
  let turn = 0;
  let activeConcurrent = 0;
  let maxConcurrent = 0;

  const result = await runLoopWithDefaults(
    { userGoal: "Inspect two files in parallel" },
    {
      callModel: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              { id: "r1", name: "read_file", arguments: { path: "a.ino" } },
              { id: "r2", name: "read_file", arguments: { path: "b.ino" } },
              { id: "r3", name: "list_workspace_files", arguments: {} },
            ],
          };
        }
        return { ok: true, reply: "Inspected all files." };
      },
      runTool: async (toolName, args) => {
        activeConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        await new Promise((r) => setTimeout(r, args.path === "a.ino" ? 25 : 5));
        activeConcurrent--;
        return {
          toolName,
          success: true,
          elapsedMs: 10,
          output: { path: args.path || "workspace", content: `ok:${args.path || "list"}` },
        };
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(maxConcurrent, 3, "all 3 read-only tools should run concurrently via Promise.all");
  assert.equal(result.steps.length, 3);
  assert.deepEqual(
    result.steps.map((s) => s.args.path || s.toolName),
    ["a.ino", "b.ino", "list_workspace_files"]
  );
});

test("historyMessages is returned on max_steps_reached for Continue/Switch model", async () => {
  let calls = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Keep exploring",
      maxSteps: 2,
    },
    {
      callModel: async () => {
        calls++;
        return {
          ok: true,
          toolCalls: [
            { id: `c${calls}`, name: "find_files", arguments: { pattern: `f${calls}.h` } },
          ],
        };
      },
      runTool: async (toolName) => createToolResult(toolName, { files: [] }, { elapsedMs: 2 }),
    }
  );

  assert.equal(result.status, "max_steps_reached");
  assert.ok(Array.isArray(result.historyMessages));
  assert.ok(result.historyMessages.length >= 5);
  assert.equal(result.historyMessages[0].role, "user");
  assert.ok(result.historyMessages.every((m) => m.role !== "system"));
});

test("unchanged diagnostics stop after 3 unchanged checks with a concrete blocker summary", async () => {
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix compile error",
      maxSteps: 10,
    },
    {
      callModel: async () => {
        turn++;
        return {
          ok: true,
          toolCalls: [{ id: `c${turn}`, name: "compile_active_sketch", arguments: {} }],
        };
      },
      runTool: async (toolName) => ({
        toolName,
        success: true,
        elapsedMs: 10,
        output: {
          success: false,
          stderr: "sketch.ino:4:3: error: 'SX1278' has no member named 'setPacketReceivedAction'",
        },
      }),
    }
  );

  assert.equal(result.status, "no_progress");
  assert.equal(turn, 4, "1 initial failure + 3 unchanged diagnostics = 4 compiles");
  assert.equal(result.progress?.unchangedDiagnosticCount, 3);
  assert.ok(result.finalReply.includes("Diagnostics found:"));
  assert.ok(result.finalReply.includes("setPacketReceivedAction"));
  assert.ok(result.finalReply.includes("Current compile state:"));
  assert.ok(result.finalReply.includes("Next recommended action:"));
});

test("max_steps_reached returns a real summary with diagnostics, files, compile state, and next action", async () => {
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix compile error",
      autonomyMode: "review",
      maxSteps: 2,
    },
    {
      callModel: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [{ id: "d1", name: "get_compile_diagnostics", arguments: {} }],
          };
        }
        return {
          ok: true,
          toolCalls: [
            {
              id: "p1",
              name: "apply_patch",
              arguments: {
                path: "sketch.ino",
                edits: [{ old_text: "a();", new_text: "b();" }],
                summary: "Update call",
              },
            },
          ],
        };
      },
      runTool: async (toolName, args) => {
        if (toolName === "get_compile_diagnostics") {
          return {
            toolName,
            success: true,
            elapsedMs: 4,
            output: {
              success: false,
              diagnostics: [
                { severity: "error", file: "sketch.ino", line: 2, message: "missing b()" },
              ],
            },
          };
        }
        return {
          toolName,
          success: true,
          elapsedMs: 4,
          output: {
            path: args.path,
            applied: false,
            staged: true,
            originalContent: "a();",
            newContent: "b();",
            summary: args.summary,
          },
        };
      },
    }
  );

  assert.equal(result.status, "max_steps_reached");
  assert.ok(!result.finalReply.includes("Review the step timeline"));
  assert.ok(result.finalReply.includes("Diagnostics found:"));
  assert.ok(result.finalReply.includes("missing b()"));
  assert.ok(result.finalReply.includes("Files changed:** sketch.ino (staged for review)"));
  assert.ok(result.finalReply.includes("Current compile state:"));
  assert.ok(result.finalReply.includes("Next recommended action:"));
  assert.ok(result.resumeSummary && result.resumeSummary.includes("Files changed: sketch.ino"));
});
