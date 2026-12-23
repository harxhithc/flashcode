// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { CORE_DEFAULT_TOOLS } from "./toolPolicy.ts";
import { buildToolResultEnvelope } from "./envelope.ts";
import { userExplicitlyRequestedExplanation } from "./turnHeuristics.ts";
import { runLoopWithDefaults } from "./testUtils.mjs";

test("maybeEnrichCompileFailure forwards both stdoutTail and stderr and enriches failed apply_patch verification", async () => {
  const capturedRepairLogs = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix RadioLib compile error",
      sketchDir: "/tmp/lora_spotter",
    },
    {
      buildRepairContext: async (_dir, _fqbn, rawLogs) => {
        capturedRepairLogs.push(rawLogs);
        return {
          promptContext:
            capturedRepairLogs.length === 1
              ? "## 1. Exact Diagnostics\n1. [Error] radio_manager.cpp:4:21: no matching function"
              : "## 1. Exact Diagnostics\n1. [Error] radio_manager.cpp:5:9: 'class SX1278' has no member named 'setPacketReceivedAction'",
          report: { success: false, rawErrorCount: 1, rawWarningCount: 0, diagnostics: [], summary: "1 error" },
        };
      },
      callModel: async (msgs) => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        if (turn === 2) {
          assert.ok(
            msgs.some((m) => m.content.includes("[PINNED_REPAIR_CONTEXT]")),
            "compile_active_sketch failure must inject [PINNED_REPAIR_CONTEXT]"
          );
          return {
            ok: true,
            toolCalls: [
              {
                id: "p1",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "radio.begin(868.0);", new_text: "ConfigLoRa_t cfg; radio.begin(cfg);" }],
                  summary: "Use ConfigLoRa_t",
                  verify: true,
                },
              },
            ],
          };
        }
        assert.ok(
          msgs.some((m) => m.content.includes("setPacketReceivedAction")),
          "failed apply_patch(verify: true) must also inject [PINNED_REPAIR_CONTEXT]"
        );
        return { ok: true, reply: "See remaining setPacketReceivedAction diagnostic." };
      },
      runTool: async (name) => {
        if (name === "compile_active_sketch") {
          return {
            toolName: name,
            success: true,
            elapsedMs: 15,
            output: {
              success: false,
              stdoutTail: "Used library Version Path\nRadioLib 8.0.0 /home/user/Arduino/libraries/RadioLib",
              stderr: "radio_manager.cpp:4:21: error: no matching function for call to 'SX1278::begin'",
            },
          };
        }
        return {
          toolName: name,
          success: true,
          elapsedMs: 25,
          output: {
            success: true,
            path: "radio_manager.cpp",
            applied: true,
            changed: true,
            newContent: "ConfigLoRa_t cfg; radio.begin(cfg);",
            originalContent: "radio.begin(868.0);",
            verification: {
              compiled: true,
              success: false,
              diagnostics: [
                {
                  severity: "error",
                  file: "radio_manager.cpp",
                  line: 5,
                  column: 9,
                  message: "'class SX1278' has no member named 'setPacketReceivedAction'",
                },
              ],
            },
          },
        };
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(capturedRepairLogs.length, 2);
  assert.ok(capturedRepairLogs[0].includes("Used library Version Path"));
  assert.ok(capturedRepairLogs[0].includes("RadioLib 8.0.0"));
  assert.ok(capturedRepairLogs[0].includes("no matching function"));
  assert.ok(capturedRepairLogs[1].includes("radio_manager.cpp:5:9: error:"));
  assert.ok(capturedRepairLogs[1].includes("setPacketReceivedAction"));
});

test("Phase 3: library_api inline migration hints, per-step reasoning_effort escalation, and on-demand tool expansion", async () => {
  const inlineEnv = buildToolResultEnvelope("library_api", {
    toolName: "library_api",
    success: true,
    elapsedMs: 2,
    output: {
      library: "RadioLib",
      version: "8.0.0",
      methods: [],
      dependentTypes: [],
      replacements: [
        { removedSymbol: "setPacketReceivedAction", replacement: "setIrqAction" },
      ],
      releaseNotes: ["v8.0.0 replaced setPacketReceivedAction with setIrqAction"],
    },
  });
  assert.equal(inlineEnv.ok, true);
  assert.ok(inlineEnv.summary.includes("1 migration replacement"));
  assert.equal(inlineEnv.data.replacements[0].replacement, "setIrqAction");
  assert.ok(Array.isArray(inlineEnv.data.releaseNotes));

  const seenTurnOptions = [];
  const seenAllowedTools = [];
  let turn = 0;

  const res = await runLoopWithDefaults(
    {
      userGoal: "Fix RadioLib error in radio_manager.cpp",
      sketchDir: "/tmp/lora_reasoning_test",
      activeFileName: "radio_manager.cpp",
    },
    {
      callModel: async (_msgs, _sig, _pref, allowedTools, _prefModel, turnOpts) => {
        seenAllowedTools.push([...(allowedTools || [])]);
        seenTurnOptions.push(turnOpts);
        turn += 1;
        if (turn === 1) {
          // Routine first dispatch -> low reasoning, 2048 maxTokens, 7-tool set
          return {
            ok: true,
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        if (turn === 2) {
          // After failed compile -> escalated to medium / 4096 while keeping tool schemas stable
          return {
            ok: true,
            toolCalls: [
              {
                id: "c2",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "bad();", new_text: "good();" }],
                  summary: "Use RadioLib 8 ConfigLoRa_t",
                  verify: true,
                },
              },
            ],
          };
        }
        throw new Error(`Unexpected extra LLM turn ${turn} after clean verified patch`);
      },
      runTool: async (name) => {
        if (name === "compile_active_sketch") {
          return {
            toolName: name,
            success: true,
            elapsedMs: 10,
            output: {
              success: false,
              stderr: "radio_manager.cpp:10:5: error: no matching function for call to 'SX1278::begin'",
            },
          };
        }
        if (name === "apply_patch") {
          return {
            toolName: name,
            success: true,
            elapsedMs: 12,
            output: {
              success: true,
              path: "radio_manager.cpp",
              applied: true,
              staged: false,
              changed: true,
              summary: "Use RadioLib 8 ConfigLoRa_t",
              originalContent: "bad();",
              newContent: "good();",
              verification: { compiled: true, success: true, diagnostics: [] },
            },
          };
        }
        throw new Error(`Unexpected tool ${name}`);
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(turn, 2, "must terminate cleanly after apply_patch(verify: true) passes without an extra LLM turn");
  assert.deepEqual(seenAllowedTools[0], [...CORE_DEFAULT_TOOLS]);
  assert.deepEqual(seenAllowedTools[1], seenAllowedTools[0]);
  assert.deepEqual(seenTurnOptions[0], { maxTokens: 2048, reasoningEffort: "low" });
  assert.deepEqual(seenTurnOptions[1], { maxTokens: 4096, reasoningEffort: "medium" });
  assert.ok(res.finalReply.includes("Use RadioLib 8 ConfigLoRa_t"));
  assert.ok(res.finalReply.includes("**Outcome**"));
});

test("Phase 3: apply_patch(verify: true) still runs final explanation turn when user explicitly asked for explanation", async () => {
  assert.equal(userExplicitlyRequestedExplanation("Explain why SX1278::begin failed and fix it"), true);
  assert.equal(userExplicitlyRequestedExplanation("Fix radio_manager.cpp\n\n## 1. Exact Diagnostics\nExplain nothing"), false);

  let turn = 0;
  const res = await runLoopWithDefaults(
    {
      userGoal: "Explain why SX1278::begin failed and fix radio_manager.cpp",
      sketchDir: "/tmp/lora_explain_test",
      activeFileName: "radio_manager.cpp",
    },
    {
      callModel: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "p1",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "bad();", new_text: "good();" }],
                  summary: "Fix ConfigLoRa_t",
                  verify: true,
                },
              },
            ],
          };
        }
        return {
          ok: true,
          reply: "RadioLib 8.0.0 replaced positional float arguments with ConfigLoRa_t.",
        };
      },
      runTool: async () => ({
        toolName: "apply_patch",
        success: true,
        elapsedMs: 5,
        output: {
          success: true,
          path: "radio_manager.cpp",
          applied: true,
          staged: false,
          changed: true,
          summary: "Fix ConfigLoRa_t",
          originalContent: "bad();",
          newContent: "good();",
          verification: { compiled: true, success: true, diagnostics: [] },
        },
      }),
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(turn, 2, "must allow explanation turn when user explicitly asked why/explain");
  assert.ok(res.finalReply.includes("RadioLib 8.0.0 replaced positional float arguments"));
});

test("runAutonomousAgentLoop sums tokenUsage across turns and keeps allowedTools stable across compile failures and diagnosis misses", async () => {
  const seenAllowedTools = [];
  const traceEvents = [];
  let turn = 0;

  const res = await runLoopWithDefaults(
    {
      userGoal: "Fix sketch.ino compile error",
      sketchDir: "/tmp/token_usage_test",
    },
    {
      onTraceEvent: (evt) => traceEvents.push(evt),
      callModel: async (_msgs, _sig, _pref, allowedTools) => {
        seenAllowedTools.push([...(allowedTools || [])]);
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            providerName: "Anthropic",
            model: "claude-sonnet-4-5",
            usage: {
              promptTokens: 1200,
              completionTokens: 150,
              totalTokens: 1350,
              cachedTokens: 0,
              cacheCreationTokens: 900,
            },
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        if (turn === 2) {
          // Diagnosis miss (non-productive failed read)
          return {
            ok: true,
            providerName: "Anthropic",
            model: "claude-sonnet-4-5",
            usage: {
              promptTokens: 1400,
              completionTokens: 80,
              totalTokens: 1480,
              cachedTokens: 900,
            },
            toolCalls: [{ id: "r1", name: "read_file", arguments: { path: "missing.h" } }],
          };
        }
        return {
          ok: true,
          providerName: "Anthropic",
          model: "claude-sonnet-4-5",
          usage: {
            promptTokens: 1500,
            completionTokens: 60,
            totalTokens: 1560,
            cachedTokens: 1100,
          },
          reply: "Verified root cause.",
        };
      },
      runTool: async (name) => {
        if (name === "compile_active_sketch") {
          return {
            toolName: name,
            success: true,
            elapsedMs: 10,
            output: {
              success: false,
              stderr: "sketch.ino:4:1: error: 'x' was not declared in this scope",
            },
          };
        }
        if (name === "read_file") {
          return {
            toolName: name,
            success: false,
            elapsedMs: 3,
            output: {},
            error: "File not found: missing.h",
          };
        }
        throw new Error(`Unexpected tool ${name}`);
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(turn, 3);
  assert.deepEqual(seenAllowedTools[0], [...CORE_DEFAULT_TOOLS]);
  assert.deepEqual(seenAllowedTools[1], seenAllowedTools[0]);
  assert.deepEqual(seenAllowedTools[2], seenAllowedTools[0]);

  assert.deepEqual(res.tokenUsage, {
    promptTokens: 4100,
    completionTokens: 290,
    totalTokens: 4390,
    cachedTokens: 2000,
    cacheCreationTokens: 900,
  });

  const modelTurns = traceEvents.filter((e) => e.type === "model_turn");
  assert.equal(modelTurns.length, 3);
  assert.equal(modelTurns[1].cachedTokens, 900);

  const runFinish = traceEvents.find((e) => e.type === "run_finish");
  assert.ok(runFinish);
  assert.equal(runFinish.promptTokens, 4100);
  assert.equal(runFinish.completionTokens, 290);
  assert.equal(runFinish.cachedTokens, 2000);
});
