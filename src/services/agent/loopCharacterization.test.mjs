// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";

test("characterization: multi-step scripted run preserves exact step and tool ordering", async () => {
  const observedOrder = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Read sketch.ino, patch setup, and compile to verify",
      maxSteps: 6,
    },
    {
      callModel: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            reply: "",
            toolCalls: [{ id: "tc_read", name: "read_file", arguments: { path: "sketch.ino" } }],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            reply: "",
            toolCalls: [
              {
                id: "tc_patch",
                name: "apply_patch",
                arguments: { path: "sketch.ino", old_text: "a", new_text: "b", summary: "Fix pin" },
              },
            ],
          };
        }
        if (turn === 3) {
          return {
            ok: true,
            reply: "",
            toolCalls: [{ id: "tc_compile", name: "compile_active_sketch", arguments: {} }],
          };
        }
        return { ok: true, reply: "All done.", toolCalls: [] };
      },
      runTool: async (toolName, args) => {
        observedOrder.push(`${toolName}:${args.path ?? ""}`);
        if (toolName === "read_file") {
          return createToolResult(toolName, { path: "sketch.ino", content: "void setup() {}", startLine: 1, endLine: 1 });
        }
        if (toolName === "apply_patch") {
          return createToolResult(toolName, {
            path: "sketch.ino",
            applied: true,
            changed: true,
            newContent: "void setup() { pinMode(2, OUTPUT); }",
            summary: "Fix pin",
          });
        }
        return createToolResult(toolName, { success: true, stdoutTail: "Done" });
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.deepEqual(observedOrder, [
    "read_file:sketch.ino",
    "apply_patch:sketch.ino",
    "compile_active_sketch:",
    "compile_active_sketch:",
  ]);
  assert.deepEqual(
    result.steps.map((s) => `${s.stepIndex}:${s.toolName}:${s.status}`),
    [
      "1:read_file:success",
      "2:apply_patch:success",
      "2:compile_active_sketch:success",
      "3:compile_active_sketch:success",
    ]
  );
  assert.match(result.steps[2].id, /^step-2-auto-verify-/);
});

test("characterization: parallel read-only batch groups non-duplicate calls and suppresses in-batch duplicates", async () => {
  const executed = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Inspect sketch and library symbol",
      maxSteps: 4,
    },
    {
      callModel: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            reply: "",
            toolCalls: [
              { id: "p1", name: "read_file", arguments: { path: "sketch.ino" } },
              { id: "p2", name: "find_symbol", arguments: { symbol: "Wire::begin" } },
            ],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            reply: "",
            toolCalls: [
              { id: "d1", name: "read_file", arguments: { path: "sketch.ino" } },
              { id: "d2", name: "read_file", arguments: { path: "sketch.ino" } },
            ],
          };
        }
        return { ok: true, reply: "Inspected.", toolCalls: [] };
      },
      runTool: async (toolName, args) => {
        executed.push(`${toolName}:${args.path ?? args.symbol ?? ""}`);
        if (toolName === "read_file") {
          return createToolResult(toolName, { path: "sketch.ino", content: "x", startLine: 1, endLine: 1 });
        }
        return createToolResult(toolName, { symbol: "Wire::begin", matches: [{ file: "Wire.h", line: 10 }] });
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.deepEqual(executed, ["read_file:sketch.ino", "find_symbol:Wire::begin"]);
  assert.equal(result.steps.filter((s) => s.stepIndex === 2 && s.status === "failed").length, 2);
});

test("characterization: review mode stages diff without auto-applying and records denied hardware approval", async () => {
  const stagedDiffs = [];
  const appliedEdits = [];
  let hardwarePrompted = false;
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Stage patch and attempt board upload",
      autonomyMode: "review",
      maxSteps: 4,
    },
    {
      callModel: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            reply: "",
            toolCalls: [
              {
                id: "s1",
                name: "apply_patch",
                arguments: { path: "sketch.ino", old_text: "a", new_text: "b", summary: "Stage fix" },
              },
              { id: "h1", name: "upload_sketch", arguments: {} },
            ],
          };
        }
        return { ok: true, reply: "Staged for review.", toolCalls: [] };
      },
      runTool: async (toolName, args) => {
        assert.equal(args.auto_apply, false);
        return createToolResult(toolName, {
          path: "sketch.ino",
          applied: false,
          staged: true,
          originalContent: "a",
          newContent: "b",
          summary: "Stage fix",
        });
      },
      requestHardwareApproval: async () => {
        hardwarePrompted = true;
        return false;
      },
      onStageDiff: (diff) => stagedDiffs.push(diff),
      onApplyEdit: (p, c, s) => appliedEdits.push({ p, c, s }),
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(hardwarePrompted, true);
  assert.equal(appliedEdits.length, 0);
  assert.equal(stagedDiffs.length, 1);
  assert.equal(result.pendingDiffs.length, 1);
  assert.equal(result.pendingDiffs[0].summary, "Stage fix");
  assert.equal(result.steps.find((s) => s.toolName === "upload_sketch")?.status, "denied");
});

test("characterization: max_steps_reached terminates cleanly with exact step count and status", async () => {
  let turn = 0;
  const result = await runLoopWithDefaults(
    {
      userGoal: "Keep searching until cap",
      maxSteps: 2,
    },
    {
      callModel: async () => {
        turn += 1;
        return {
          ok: true,
          reply: "",
          toolCalls: [{ id: `s_${turn}`, name: "find_symbol", arguments: { symbol: `Sym${turn}` } }],
        };
      },
      runTool: async (toolName, args) =>
        createToolResult(toolName, { symbol: args.symbol, matches: [{ file: "a.h", line: turn }] }),
    }
  );

  assert.equal(turn, 2);
  assert.equal(result.status, "max_steps_reached");
  assert.equal(result.steps.length, 2);
  assert.ok(result.historyMessages.length > 0);
});

test("characterization: reasoning effort escalates from low to medium after a compile failure", async () => {
  const seenTurnOptions = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Compile sketch and fix error",
      maxSteps: 4,
      thinkingPreference: "auto",
    },
    {
      callModel: async (_msgs, _sig, _prov, _tools, _model, turnOptions) => {
        seenTurnOptions.push(turnOptions);
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            reply: "",
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        return { ok: true, reply: "Noted error.", toolCalls: [] };
      },
      runTool: async (toolName) =>
        createToolResult(toolName, { success: false, stderr: "sketch.ino:3: error: missing ';'" }),
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(seenTurnOptions[0]?.reasoningEffort, "low");
  assert.equal(seenTurnOptions[1]?.reasoningEffort, "medium");
  assert.equal(seenTurnOptions[1]?.maxTokens, 4096);
});

test("characterization: aborting signal mid-model-call returns aborted status immediately", async () => {
  const controller = new AbortController();

  const result = await runLoopWithDefaults(
    {
      userGoal: "Run task cancelled mid-stream",
      maxSteps: 3,
      signal: controller.signal,
    },
    {
      callModel: async (_msgs, signal) => {
        controller.abort();
        assert.equal(signal.aborted, true);
        return { ok: true, reply: "partial", toolCalls: [] };
      },
    }
  );

  assert.equal(result.status, "aborted");
  assert.equal(result.finalReply, "Agent stopped by user.");
});
