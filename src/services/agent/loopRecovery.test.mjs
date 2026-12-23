// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { buildContinueContext } from "../agentProgress/workingMemory.ts";
import { runLoopWithDefaults } from "./testUtils.mjs";

test("loop breaker soft-steers at streaks 2 and 4 and forces action at streak 6", async () => {
  const capturedTurns = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix SX1278::begin in radio_manager.cpp",
      maxSteps: 12,
    },
    {
      callModel: async (msgs) => {
        turn++;
        capturedTurns.push(msgs.map((m) => ({ ...m })));
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [{ id: "t1", name: "read_file", arguments: { path: "radio_manager.cpp" } }],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            toolCalls: [{ id: "t2", name: "find_symbol", arguments: { symbol: "SX1278::oldApi" } }],
          };
        }
        if (turn === 3) {
          return {
            ok: true,
            toolCalls: [{ id: "t3", name: "find_symbol", arguments: { symbol: "sx1278::oldApi()" } }],
          };
        }
        if (turn === 4) {
          return {
            ok: true,
            toolCalls: [{ id: "t4", name: "search_workspace", arguments: { query: "oldApi" } }],
          };
        }
        if (turn === 5) {
          return {
            ok: true,
            toolCalls: [{ id: "t5", name: "search_workspace", arguments: { query: "missingTwo" } }],
          };
        }
        if (turn === 6) {
          return {
            ok: true,
            toolCalls: [{ id: "t6", name: "search_workspace", arguments: { query: "missingThree" } }],
          };
        }
        if (turn === 7) {
          return {
            ok: true,
            toolCalls: [{ id: "t7", name: "search_workspace", arguments: { query: "missingFour" } }],
          };
        }
        if (turn === 8) {
          // Forced action turn obeys by patching the file
          return {
            ok: true,
            toolCalls: [
              {
                id: "t8",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "oldApi()", new_text: "newApi()" }],
                  summary: "Migrate to newApi",
                },
              },
            ],
          };
        }
        return { ok: true, reply: "Patched radio_manager.cpp and verified compile." };
      },
      runTool: async (toolName, args) => {
        if (toolName === "read_file") {
          return {
            toolName,
            success: true,
            elapsedMs: 2,
            output: { path: "radio_manager.cpp", content: "radio.oldApi();" },
          };
        }
        if (toolName === "find_symbol" || toolName === "search_workspace") {
          return { toolName, success: true, elapsedMs: 2, output: { matches: [] } };
        }
        if (toolName === "apply_patch") {
          return {
            toolName,
            success: true,
            elapsedMs: 5,
            output: {
              path: args.path,
              applied: true,
              staged: false,
              originalContent: "radio.oldApi();",
              newContent: "radio.newApi();",
              summary: args.summary,
            },
          };
        }
        if (toolName === "compile_active_sketch") {
          return {
            toolName,
            success: true,
            elapsedMs: 10,
            output: { success: true, stdoutTail: "Sketch uses 1024 bytes" },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(result.progress?.repeatedSemanticCallCount, 1);
  assert.deepEqual(result.progress?.filesChanged, ["radio_manager.cpp"]);
  assert.equal(result.progress?.compileState, "passed");

  // Turn 4 (after 2 no-evidence turns: turn 2 & turn 3) sees corrective message
  const correctiveMsg = capturedTurns[3].find((m) => m.content.includes("You already know:"));
  assert.ok(correctiveMsg, "turn 4 must receive corrective message");
  assert.ok(correctiveMsg.content.includes("Do not search again. Apply the fix or compile."));

  // Turn 6 (after 4 no-evidence turns) sees soft steering without halting
  const softSteerMsg = capturedTurns[5].find((m) => m.content.includes("Soft guidance"));
  assert.ok(softSteerMsg, "turn 6 must receive soft steering guidance");

  // Turn 8 (after 6 no-evidence turns) sees forced-action directive
  const forcedMsg = capturedTurns[7].find((m) => m.content.includes("LOOP BREAKER:"));
  assert.ok(forcedMsg, "turn 8 must receive forced-action directive");
});

test("Continue resumes from a compact run summary + relevant tail instead of full raw replay", async () => {
  const controller = new AbortController();
  const longHistory = [
    { role: "user", content: "Fix RadioLib error" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "old_1", name: "read_file", arguments: { path: "old.h" } }],
    },
    { role: "tool", toolCallId: "old_1", toolName: "read_file", content: `OLD_RAW_NOISE_${"Z".repeat(2500)}` },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "old_2", name: "find_files", arguments: { pattern: "*.h" } }],
    },
    { role: "tool", toolCallId: "old_2", toolName: "find_files", content: "MIDDLE_NOISE" },
    { role: "user", content: "[PINNED_REPAIR_CONTEXT]\nSX1278::begin(const ConfigLoRa_t&)" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "recent_1", name: "get_compile_diagnostics", arguments: {} }],
    },
    { role: "tool", toolCallId: "recent_1", toolName: "get_compile_diagnostics", content: "tail diagnostic" },
  ];

  const compact = buildContinueContext({
    historyMessages: longHistory,
    resumeSummary: "Original goal: Fix RadioLib error\nFiles changed: radio_manager.cpp",
    maxTailGroups: 1,
  });

  assert.ok(compact[0].content.startsWith("[PREVIOUS_RUN_SUMMARY]"));
  assert.ok(compact.some((m) => m.content.includes("[PINNED_REPAIR_CONTEXT]")));
  assert.ok(!compact.some((m) => m.content.includes("OLD_RAW_NOISE")), "stale raw history must not be replayed");
  assert.ok(compact.some((m) => m.content === "tail diagnostic"));

  let capturedContinueMsgs = [];
  const res = await runLoopWithDefaults(
    {
      userGoal: "Continue from where you left off and finish the fix.",
      historyMessages: longHistory,
      resumeSummary: "Original goal: Fix RadioLib error\nFiles changed: radio_manager.cpp",
    },
    {
      callModel: async (msgs) => {
        capturedContinueMsgs = msgs;
        return { ok: true, reply: "Finished fix from summary." };
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.ok(capturedContinueMsgs.some((m) => m.content.startsWith("[PREVIOUS_RUN_SUMMARY]")));
  assert.ok(!capturedContinueMsgs.some((m) => m.content.includes("OLD_RAW_NOISE")));
});

test("per-tool timeouts fail hung tools cleanly and AbortSignal cancels mid-tool immediately", async () => {
  let turn = 0;
  let capturedToolReply = "";

  const timeoutRes = await runLoopWithDefaults(
    {
      userGoal: "Read slow file",
      toolTimeoutMs: 25,
    },
    {
      callModel: async (msgs) => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [{ id: "slow1", name: "read_file", arguments: { path: "slow.ino" } }],
          };
        }
        capturedToolReply = msgs.find((m) => m.role === "tool")?.content || "";
        return { ok: true, reply: "Handled timeout." };
      },
      runTool: async () =>
        new Promise(() => {
          // Intentionally never resolves to simulate a hung tool
        }),
    }
  );

  assert.equal(timeoutRes.status, "completed");
  assert.equal(timeoutRes.steps[0].status, "failed");
  assert.ok(timeoutRes.steps[0].error?.includes("timed out"));
  assert.ok(capturedToolReply.includes("timed out"));

  const abortController = new AbortController();
  const abortStart = Date.now();
  const abortRes = await runLoopWithDefaults(
    {
      userGoal: "Cancel mid-tool",
      toolTimeoutMs: 5000,
      signal: abortController.signal,
    },
    {
      callModel: async () => ({
        ok: true,
        toolCalls: [{ id: "hang1", name: "compile_active_sketch", arguments: {} }],
      }),
      runTool: async (_tool, _args, sig) =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ toolName: "compile_active_sketch", success: true, output: {}, elapsedMs: 5000 });
          }, 5000);
          setTimeout(() => abortController.abort(), 15);
          sig.addEventListener("abort", () => {
            // observed cancellation propagation
          });
        }),
    }
  );

  assert.equal(abortRes.status, "aborted");
  assert.ok(Date.now() - abortStart < 1000, "abort should resolve immediately without waiting for timeout");
  assert.equal(abortRes.steps[0].status, "aborted");
});

test("compaction-aware cache restores evicted read_file while still blocking uncompacted duplicates", async () => {
  let turn = 0;
  let f1DiskReads = 0;
  let f2DiskReads = 0;
  const seenToolPayloadsByTurn = [];

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix radio_manager.cpp without hitting duplicate skip after compaction",
      sketchDir: "/tmp/sketch_cache_recovery",
      activeFileName: "radio_manager.cpp",
      maxSteps: 10,
      capability: {
        supportsNativeTools: true,
        contextWindow: 32_768,
        maxOutputTokens: 2048,
        smallModelMode: false,
        rateLimitProfile: "standard",
      },
    },
    {
      callModel: async (messages) => {
        seenToolPayloadsByTurn.push(messages.filter((m) => m.role === "tool").map((m) => m.content));
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [{ id: "r1", name: "read_file", arguments: { path: "f1.ino" } }],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            toolCalls: [{ id: "r2", name: "read_file", arguments: { path: "f2.ino" } }],
          };
        }
        if (turn === 3) {
          // Re-read f1.ino after compaction shrank it -> should restore cleanly from cache
          return {
            ok: true,
            toolCalls: [{ id: "r3", name: "read_file", arguments: { path: "f1.ino" } }],
          };
        }
        if (turn === 4) {
          // Immediately re-request f1.ino while the restored output is still uncompacted -> blocked
          return {
            ok: true,
            toolCalls: [{ id: "r4", name: "read_file", arguments: { path: "f1.ino" } }],
          };
        }
        if (turn === 5) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "p1",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  old_text: "a();",
                  new_text: "b();",
                  summary: "Fix init",
                },
              },
            ],
          };
        }
        return { ok: true, reply: "Patched and verified cleanly." };
      },
      runTool: async (toolName, args) => {
        if (toolName === "read_file") {
          if (args.path === "f1.ino") {
            f1DiskReads++;
            return {
              toolName,
              success: true,
              elapsedMs: 5,
              output: { path: "f1.ino", startLine: 1, endLine: 120, content: "F1_BODY_" + "x".repeat(5500) },
            };
          }
          if (args.path === "f2.ino") {
            f2DiskReads++;
            return {
              toolName,
              success: true,
              elapsedMs: 5,
              output: { path: "f2.ino", startLine: 1, endLine: 40, content: "F2_BODY_" + "y".repeat(2500) },
            };
          }
        }
        if (toolName === "apply_patch") {
          return {
            toolName,
            success: true,
            elapsedMs: 12,
            output: {
              path: args.path,
              applied: true,
              staged: false,
              summary: args.summary,
              originalContent: "a();",
              newContent: "b();",
              verification: { compiled: true, success: true, diagnostics: [] },
            },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(f1DiskReads, 1, "evicted f1.ino should restore from cache without extra disk I/O");
  assert.equal(f2DiskReads, 1);
  assert.equal(result.steps[2].status, "success", "evicted f1.ino re-read must succeed cleanly");
  assert.equal(
    result.steps[3].error,
    "Duplicate tool call skipped.",
    "still-visible uncompacted f1.ino duplicate call must remain blocked"
  );
  // Turn 3 saw compacted f1.ino; Turn 4 must receive full restored F1_BODY again
  assert.ok(seenToolPayloadsByTurn[2][0].includes('"compacted":true'));
  assert.ok(seenToolPayloadsByTurn[3].some((content) => content.includes("F1_BODY_")));
});
