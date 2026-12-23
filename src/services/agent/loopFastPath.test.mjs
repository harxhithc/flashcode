// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { buildAutonomousSystemPrompt } from "./prompts.ts";
import { isConceptualQuestion, isConversationalTurn } from "./turnHeuristics.ts";
import { selectAgentToolNames } from "./toolPolicy.ts";
import { getModelCapabilityProfile } from "../providerAdapters/capabilities.ts";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";

test("multi-file creation goal exposes propose_file_edit, defers premature stop after 1 file, and verifies complete sketch", async () => {
  const seenAllowedTools = [];
  const appliedEdits = [];
  let compileCount = 0;
  let turn = 0;

  const focusedMulti = selectAgentToolNames({
    smallModelMode: false,
    includeFileCreation: true,
  });
  assert.ok(focusedMulti.includes("propose_file_edit"));
  assert.ok(focusedMulti.includes("list_workspace_files"));

  const smallMulti = selectAgentToolNames({
    smallModelMode: true,
    includeFileCreation: true,
  });
  assert.ok(smallMulti.includes("propose_file_edit"));

  const res = await runLoopWithDefaults(
    {
      userGoal: "create 2 different files in same sketch folder like utils.h and utils.cpp",
      sketchDir: "/tmp/flashcode-multifile-sketch",
      currentCode: "void setup() {}\nvoid loop() {}\n",
    },
    {
      createCheckpoint: async () => "cp_multi",
      onApplyEdit: (path, content) => {
        appliedEdits.push({ path, content });
      },
      callModel: async (_msgs, _sig, _pref, allowedTools) => {
        seenAllowedTools.push(allowedTools);
        turn += 1;
        if (turn === 1) {
          // Turn 1: creates only utils.h; even if verify=true, multi-file guard must not exit prematurely
          return {
            ok: true,
            toolCalls: [
              {
                id: "m1",
                name: "apply_patch",
                arguments: {
                  path: "utils.h",
                  edits: [{ old_text: "", new_text: "#pragma once\nvoid initBlink();\n" }],
                  summary: "Create utils.h",
                  verify: true,
                },
              },
            ],
          };
        }
        if (turn === 2) {
          // Turn 2: creates utils.cpp and updates sketch.ino
          return {
            ok: true,
            toolCalls: [
              {
                id: "m2",
                name: "propose_file_edit",
                arguments: {
                  path: "utils.cpp",
                  new_content: '#include "utils.h"\n#include <Arduino.h>\nvoid initBlink() {}\n',
                  summary: "Create utils.cpp",
                },
              },
              {
                id: "m3",
                name: "propose_file_edit",
                arguments: {
                  path: "sketch.ino",
                  new_content: '#include "utils.h"\nvoid setup() { initBlink(); }\nvoid loop() {}\n',
                  summary: "Update sketch.ino to call initBlink()",
                },
              },
            ],
          };
        }
        return { ok: true, reply: "Created utils.h, utils.cpp, and updated sketch.ino." };
      },
      runTool: async (toolName, args) => {
        if (toolName === "apply_patch") {
          return {
            toolName,
            success: true,
            elapsedMs: 5,
            output: {
              path: args.path,
              isNewFile: true,
              applied: true,
              changed: true,
              newContent: args.edits[0].new_text,
              originalContent: "",
              summary: args.summary,
              verification: { compiled: true, success: true, diagnostics: [] },
            },
          };
        }
        if (toolName === "propose_file_edit") {
          return {
            toolName,
            success: true,
            elapsedMs: 5,
            output: {
              path: args.path,
              isNewFile: args.path !== "sketch.ino",
              applied: true,
              changed: true,
              newContent: args.new_content,
              originalContent: "",
              summary: args.summary,
            },
          };
        }
        if (toolName === "compile_active_sketch") {
          compileCount += 1;
          return {
            toolName,
            success: true,
            elapsedMs: 12,
            output: { success: true, stdoutTail: "Done compiling." },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.ok(seenAllowedTools[0]?.includes("propose_file_edit"));
  assert.equal(appliedEdits.length, 3);
  assert.deepEqual(
    appliedEdits.map((e) => e.path),
    ["utils.h", "utils.cpp", "sketch.ino"]
  );
  assert.deepEqual(res.progress.filesChanged, ["utils.h", "utils.cpp", "sketch.ino"]);
  assert.ok(compileCount >= 1);
  assert.ok(res.steps.some((s) => s.title === "Created utils.h"));
  assert.ok(res.steps.some((s) => s.title === "Created utils.cpp"));
});

test("conversational fast-path skips tool schemas and workspace listing for greetings", async () => {
  assert.equal(isConversationalTurn("hi"), true);
  assert.equal(isConversationalTurn("Hello Flash!"), true);
  assert.equal(isConversationalTurn("Fix main.ino compile error"), false);
  assert.equal(isConversationalTurn("read main.ino"), false);

  let captured;
  let toolRunCount = 0;
  const res = await runLoopWithDefaults(
    {
      userGoal: "hi",
      sketchDir: "/tmp/blink",
      activeFileName: "main.ino",
      currentCode: "void setup() {}\nvoid loop() {}",
    },
    {
      callModel: async (messages, _sig, _prov, allowedTools) => {
        captured = { messages, allowedTools };
        return { ok: true, reply: "Hi! How can I help with your sketch?" };
      },
      runTool: async () => {
        toolRunCount += 1;
        return createToolResult("noop");
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(toolRunCount, 0);
  assert.deepEqual(captured.allowedTools, []);
  assert.equal(captured.messages.length, 2);
  assert.equal(captured.messages[1].content, "hi");
  assert.ok(captured.messages[0].content.length < 260);
});

test("conversationalTurn passes thinkingMode off/medium and maxTokens 192 with tightened prompt", async () => {
  const seen = [];
  const capability = getModelCapabilityProfile("lmstudio", "qwen3.5-4b", "http://localhost:1234/v1");

  const runGreeting = async (thinkingPreference) => {
    await runLoopWithDefaults(
      {
        userGoal: "hi",
        sketchDir: "/tmp/blink",
        activeFileName: "main.ino",
        currentCode: "void setup() {}\nvoid loop() {}",
        capability,
        thinkingPreference,
      },
      {
        callModel: async (messages, _sig, _prov, allowedTools, _model, turnOptions) => {
          seen.push({ messages, allowedTools, turnOptions });
          return { ok: true, reply: "Hi!" };
        },
      }
    );
  };

  await runGreeting("auto");
  await runGreeting("on");

  assert.equal(
    seen[0].messages[0].content,
    "You are Flash, FlashCode IDE's embedded systems assistant. Reply briefly."
  );
  assert.deepEqual(seen[0].turnOptions, { maxTokens: 192, thinkingMode: "off" });
  assert.deepEqual(seen[1].turnOptions, {
    maxTokens: 192,
    thinkingMode: "medium",
    reasoningEffort: "medium",
  });
});

test("conceptual Q&A fast-path for smallModelMode skips tools, workspace listing, and inline code", async () => {
  assert.equal(isConceptualQuestion("what is I2C pull-up resistor value?"), true);
  assert.equal(isConceptualQuestion("explain PWM"), true);
  assert.equal(isConceptualQuestion("Fix main.ino"), false);
  assert.equal(isConceptualQuestion("what is wrong with my sketch?"), false);
  assert.equal(isConceptualQuestion("explain why compile failed"), false);
  assert.equal(isConceptualQuestion("what is PWM?", { hasAttachments: true }), false);
  assert.equal(isConceptualQuestion("what is PWM?", { hasToolHistory: true }), false);

  const capability = getModelCapabilityProfile("lmstudio", "qwen3.5-4b", "http://localhost:1234/v1");
  let captured;
  let toolRunCount = 0;

  const res = await runLoopWithDefaults(
    {
      userGoal: "what is I2C pull-up resistor value?",
      sketchDir: "/tmp/i2c_test",
      activeFileName: "main.ino",
      currentCode: "void setup() { Wire.begin(); }",
      capability,
    },
    {
      callModel: async (messages, _sig, _prov, allowedTools, _model, turnOptions) => {
        captured = { messages, allowedTools, turnOptions };
        return { ok: true, reply: "Typically 4.7k ohm for 100kHz-400kHz I2C on 3.3V/5V." };
      },
      runTool: async () => {
        toolRunCount += 1;
        return createToolResult("noop");
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(toolRunCount, 0);
  assert.deepEqual(captured.allowedTools, []);
  assert.deepEqual(captured.turnOptions, { maxTokens: 512, thinkingMode: "off" });
  assert.equal(captured.messages.length, 2);
  assert.equal(captured.messages[1].content, "what is I2C pull-up resistor value?");
  assert.equal(captured.messages[1].content.includes("Wire.begin"), false);
  assert.ok(captured.messages[0].content.length < 300);
});

test("system prefix messages[0] stays byte-identical across multi-step runs and records ttftMs + thinkingMode trace", async () => {
  const manyFiles = Array.from({ length: 25 }, (_, i) => `file_${String(24 - i).padStart(2, "0")}.h`);
  const smallPromptManyFiles = buildAutonomousSystemPrompt({
    sketchDir: "/tmp/prefix_test",
    maxSteps: 10,
    smallModelMode: true,
    workspaceFiles: manyFiles,
  });
  assert.equal(smallPromptManyFiles.includes("Workspace files:"), false);

  const largePromptSorted = buildAutonomousSystemPrompt({
    sketchDir: "/tmp/prefix_test",
    maxSteps: 10,
    smallModelMode: false,
    workspaceFiles: ["z.cpp", "a.ino", "m.h"],
  });
  assert.ok(largePromptSorted.includes("Workspace files: a.ino, m.h, z.cpp"));

  const seenSystemPrompts = [];
  const traceEvents = [];
  let turn = 0;

  const res = await runLoopWithDefaults(
    {
      userGoal: "Fix main.ino compile error",
      sketchDir: "/tmp/prefix_stability",
      activeFileName: "main.ino",
      thinkingPreference: "off",
    },
    {
      onTraceEvent: (ev) => traceEvents.push(ev),
      buildRepairContext: async () => ({
        report: { success: false, rawErrorCount: 1, rawWarningCount: 0, diagnostics: [], summary: "1 error" },
        promptContext: "int x = 0;",
      }),
      callModel: async (messages, _sig, _prov, _tools, _model, turnOptions) => {
        seenSystemPrompts.push(messages[0]?.content);
        turn += 1;
        if (turn === 1) {
          assert.deepEqual(turnOptions, { maxTokens: 2048, thinkingMode: "off" });
          return {
            ok: true,
            ttftMs: 125,
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            ttftMs: 95,
            toolCalls: [{ id: "s1", name: "find_symbol", arguments: { symbol: "missingA" } }],
          };
        }
        if (turn === 3) {
          return {
            ok: true,
            ttftMs: 90,
            toolCalls: [{ id: "s2", name: "find_symbol", arguments: { symbol: "missingB" } }],
          };
        }
        return { ok: true, ttftMs: 80, reply: "Done after diagnostics." };
      },
      runTool: async (name) => {
        if (name === "compile_active_sketch") {
          return {
            toolName: name,
            success: true,
            elapsedMs: 5,
            output: { success: false, stderr: "main.ino:1:1: error: 'x' undeclared" },
          };
        }
        return {
          toolName: name,
          success: true,
          elapsedMs: 3,
          output: { matches: [] },
        };
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(seenSystemPrompts.length, 4);
  for (let i = 1; i < seenSystemPrompts.length; i++) {
    assert.equal(seenSystemPrompts[i], seenSystemPrompts[0]);
  }

  const modelTurns = traceEvents.filter((e) => e.type === "model_turn");
  assert.equal(modelTurns.length, 4);
  assert.equal(modelTurns[0].ttftMs, 125);
  assert.equal(modelTurns[0].thinkingMode, "off");
  assert.equal(modelTurns[1].ttftMs, 95);
  assert.equal(modelTurns[1].thinkingMode, "off");
});

test("single-file auto-mode apply_patch defaults verify=true and completes deterministically in 1 LLM call", async () => {
  let modelCalls = 0;
  let capturedPatchArgs = null;
  const res = await runLoopWithDefaults(
    {
      userGoal:
        "Fix EEPROM.update error.\nPreflight declarations below are authoritative.\n## 1. Exact Diagnostics\n1. [Error] main.ino:1:1: no member named 'update'",
      autonomyMode: "auto",
      activeFileName: "main.ino",
      currentCode: "void setup() { EEPROM.update(0, 1); }\nvoid loop() {}\n",
    },
    {
      createCheckpoint: async () => "cp_1",
      callModel: async () => {
        modelCalls += 1;
        return {
          ok: true,
          toolCalls: [
            {
              id: "p1",
              name: "apply_patch",
              arguments: {
                path: "main.ino",
                edits: [{ old_text: "EEPROM.update(0, 1);", new_text: "EEPROM.write(0, 1); EEPROM.commit();" }],
                summary: "Replace EEPROM.update with write + commit",
              },
            },
          ],
        };
      },
      runTool: async (toolName, args) => {
        if (toolName === "apply_patch") {
          capturedPatchArgs = args;
          return {
            toolName,
            success: true,
            elapsedMs: 10,
            output: {
              path: "main.ino",
              applied: true,
              changed: true,
              summary: args.summary,
              originalContent: "void setup() { EEPROM.update(0, 1); }\n",
              newContent: "void setup() { EEPROM.write(0, 1); EEPROM.commit(); }\n",
              verification: { compiled: true, success: true, diagnostics: [] },
            },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(modelCalls, 1);
  assert.equal(capturedPatchArgs?.verify, true);
  assert.ok(res.finalReply.includes("verified compile passed"));
});

test("auto-verify compile pass after edit without inline verify completes without a wasted summary LLM call", async () => {
  let modelCalls = 0;
  const res = await runLoopWithDefaults(
    {
      userGoal:
        "Fix sketch compilation error.\nPreflight declarations below are authoritative.\n## 1. Exact Diagnostics\n1. [Error] main.ino:1:1: missing Serial.begin",
      autonomyMode: "auto",
      activeFileName: "main.ino",
      currentCode: "void setup() {}\nvoid loop() {}\n",
    },
    {
      createCheckpoint: async () => "cp_2",
      callModel: async () => {
        modelCalls += 1;
        return {
          ok: true,
          toolCalls: [
            {
              id: "e1",
              name: "propose_file_edit",
              arguments: {
                path: "main.ino",
                new_content: "void setup() { Serial.begin(115200); }\nvoid loop() {}\n",
                summary: "Initialize Serial",
              },
            },
          ],
        };
      },
      runTool: async (toolName, args) => {
        if (toolName === "propose_file_edit") {
          return {
            toolName,
            success: true,
            elapsedMs: 5,
            output: {
              path: "main.ino",
              applied: true,
              changed: true,
              summary: args.summary,
              originalContent: "void setup() {}\nvoid loop() {}\n",
              newContent: args.new_content,
            },
          };
        }
        if (toolName === "compile_active_sketch") {
          return {
            toolName,
            success: true,
            elapsedMs: 10,
            output: { success: true, stdoutTail: "Done compiling." },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.equal(modelCalls, 1);
  assert.ok(res.finalReply.includes("verified compile passed"));
});
