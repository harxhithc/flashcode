// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { compactCompilerStderr } from "./budget.ts";
import { compactToolOutputForModel } from "./toolOutput.ts";
import { buildToolResultEnvelope } from "./envelope.ts";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";

test("Phase 2 deduplicates diagnostics and context across prompt, stderr, get_compile_diagnostics, and pinned repair context", async () => {
  const dedupStderr = compactCompilerStderr(
    [
      "radio_manager.cpp:4:21: error: no matching function for call to 'SX1278::begin'",
      "radio_manager.cpp:4:21: error: no matching function for call to 'SX1278::begin'",
      "radio_manager.cpp:5:9: error: 'class SX1278' has no member named 'setPacketReceivedAction'",
      "Used library Version Path",
      "RadioLib 8.0.0 /tmp/libs/RadioLib",
    ].join("\n"),
    2400
  );
  assert.equal(
    dedupStderr.split("no matching function for call to 'SX1278::begin'").length - 1,
    1,
    "duplicate diagnostic lines should be removed from stderr"
  );
  assert.ok(dedupStderr.includes("RadioLib 8.0.0"), "Used library table must be preserved");

  const diagToolOut = compactToolOutputForModel("get_compile_diagnostics", {
    success: false,
    includeChains: ["from radio_manager.cpp:1:", "from radio_manager.cpp:1:"],
    diagnostics: [
      {
        severity: "error",
        file: "radio_manager.cpp",
        line: 4,
        message: "no matching function for call to 'SX1278::begin'",
        sourceLine: "  int state = radio.begin(868.0);",
        contextLines: [
          { line: 3, text: "void setupRadio() {", isTarget: false },
          { line: 4, text: "  int state = radio.begin(868.0);", isTarget: true },
          { line: 5, text: "  radio.setPacketReceivedAction(onRx);", isTarget: false },
        ],
        notes: ["candidate: int16_t begin(const ConfigLoRa_t&)"],
      },
      {
        severity: "error",
        file: "radio_manager.cpp",
        line: 4,
        message: "no matching function for call to 'SX1278::begin'",
        notes: ["candidate: int16_t begin(const ConfigLoRa_t&)"],
      },
      {
        severity: "error",
        file: "radio_manager.cpp",
        line: 5,
        message: "'class SX1278' has no member named 'setPacketReceivedAction'",
        sourceLine: "  radio.setPacketReceivedAction(onRx);",
        contextLines: [
          { line: 4, text: "  int state = radio.begin(868.0);", isTarget: false },
          { line: 5, text: "  radio.setPacketReceivedAction(onRx);", isTarget: true },
        ],
        notes: ["candidate: int16_t begin(const ConfigLoRa_t&)"],
      },
    ],
  });

  assert.equal(diagToolOut.diagnostics.length, 2, "exact duplicate diagnostic must be dropped");
  assert.equal(diagToolOut.diagnostics[0].sourceLine, undefined, "sourceLine omitted when contextLines present");
  assert.equal(diagToolOut.diagnostics[1].contextLines, undefined, "overlapping contextLines must not repeat");
  assert.equal(diagToolOut.diagnostics[1].notes, undefined, "duplicate notes must not repeat");
  assert.equal(diagToolOut.includeChains.length, 1, "duplicate includeChains must be collapsed");

  // Verify initial user prompt skips redundant currentCode inline when preflight source range covers activeFileName,
  // and maybeEnrichCompileFailure skips re-injecting identical [PINNED_REPAIR_CONTEXT]
  let turn = 0;
  let capturedTurn1 = [];
  let capturedTurn2 = [];
  const preflightPack = [
    "## 1. Exact Diagnostics",
    "1. [Error] radio_manager.cpp:4:21: no matching function for call to 'SX1278::begin'",
    "",
    "## 2. Failing Source Range",
    "- `radio_manager.cpp` (lines 1-6):",
    "```cpp",
    ">>    4 |   int state = radio.begin(868.0);",
    "```",
  ].join("\n");

  const res = await runLoopWithDefaults(
    {
      userGoal: `Fix this compiler error.\n\n${preflightPack}`,
      activeFileName: "radio_manager.cpp",
      currentCode: "#include <RadioLib.h>\nvoid setupRadio() {\n  int state = radio.begin(868.0);\n}\n",
    },
    {
      buildRepairContext: async () => ({
        promptContext: preflightPack,
        report: { success: false, rawErrorCount: 1, rawWarningCount: 0, diagnostics: [], summary: "1 error" },
      }),
      callModel: async (msgs) => {
        turn++;
        if (turn === 1) {
          capturedTurn1 = msgs;
          return {
            ok: true,
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        capturedTurn2 = msgs;
        return { ok: true, reply: "Done." };
      },
      runTool: async (name) => ({
        toolName: name,
        success: true,
        elapsedMs: 10,
        output: { success: false, stderr: "radio_manager.cpp:4:21: error: no matching function" },
      }),
    }
  );

  assert.equal(res.status, "completed");
  assert.ok(
    !capturedTurn1.some((m) => m.content.includes("Active editor buffer (radio_manager.cpp)")),
    "currentCode should not be duplicated when preflight Failing Source Range already covers activeFileName"
  );
  assert.equal(
    capturedTurn2.filter((m) => m.content.startsWith("[PINNED_REPAIR_CONTEXT]")).length,
    0,
    "identical [PINNED_REPAIR_CONTEXT] already in preflight userGoal should not be duplicated"
  );
});

test("Phase 3 tool result envelopes, dry-run/no-op apply_patch, and new library tools work end-to-end", async () => {
  const capturedAllowedTools = [];
  const capturedToolMessages = [];
  let turn = 0;

  const env = buildToolResultEnvelope("library_migration", {
    toolName: "library_migration",
    success: true,
    output: {
      library: "RadioLib",
      installedVersion: "8.0.0",
      replacements: [{ removedSymbol: "setPacketReceivedAction", replacement: "setIrqAction" }],
    },
    elapsedMs: 3,
  });
  assert.equal(env.ok, true);
  assert.ok(env.summary.includes("RadioLib"));
  assert.ok(env.data.replacements);
  assert.ok(env.next);

  const res = await runLoopWithDefaults(
    {
      userGoal: "Migrate RadioLib 7 to 8",
      sketchDir: "/tmp/lora",
      activeFileName: "radio_manager.cpp",
      portName: undefined,
      hasAttachments: false,
    },
    {
      callModel: async (msgs, _sig, _pref, allowedTools) => {
        capturedAllowedTools.push(allowedTools);
        for (const m of msgs) {
          if (m.role === "tool") capturedToolMessages.push(JSON.parse(m.content));
        }
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "m1",
                name: "library_migration",
                arguments: { library: "RadioLib", symbol: "SX1278::setPacketReceivedAction" },
              },
              {
                id: "a1",
                name: "library_api",
                arguments: { library: "RadioLib", class_name: "SX1278", symbol: "begin" },
              },
            ],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "p_dry",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "a();", new_text: "b();" }],
                  summary: "Dry run",
                  dry_run: true,
                },
              },
            ],
          };
        }
        if (turn === 3) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "p_real",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "a();", new_text: "b();" }],
                  summary: "Apply verified patch",
                  verify: true,
                },
              },
            ],
          };
        }
        return { ok: true, reply: "Migrated to setIrqAction and ConfigLoRa_t." };
      },
      runTool: async (toolName, args) => {
        if (toolName === "library_migration") {
          return {
            toolName,
            success: true,
            elapsedMs: 2,
            output: {
              library: "RadioLib",
              installedVersion: "8.0.0",
              replacements: [
                { removedSymbol: "setPacketReceivedAction", replacement: "setIrqAction" },
              ],
            },
          };
        }
        if (toolName === "library_api") {
          return {
            toolName,
            success: true,
            elapsedMs: 2,
            output: {
              library: "RadioLib",
              version: "8.0.0",
              methods: [{ symbol: "begin", signature: "int16_t begin(const ConfigLoRa_t& cfg);" }],
              dependentTypes: [{ name: "ConfigLoRa_t", fields: [{ name: "freq", fieldType: "float" }] }],
            },
          };
        }
        if (toolName === "apply_patch") {
          if (args.dry_run) {
            return {
              toolName,
              success: true,
              elapsedMs: 1,
              output: {
                path: args.path,
                applied: false,
                staged: false,
                dryRun: true,
                noOp: false,
                changed: true,
                summary: args.summary,
              },
            };
          }
          return {
            toolName,
            success: true,
            elapsedMs: 15,
            output: {
              path: args.path,
              applied: true,
              staged: false,
              dryRun: false,
              noOp: false,
              changed: true,
              summary: args.summary,
              originalContent: "a();",
              newContent: "b();",
              verification: { compiled: true, success: true, diagnostics: [] },
            },
          };
        }
        throw new Error(`Unexpected tool call: ${toolName}`);
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.ok(capturedAllowedTools[0]);
  assert.ok(!capturedAllowedTools[0].includes("query_attachment_chunks"));
  assert.ok(!capturedAllowedTools[0].includes("read_serial_snapshot"));
  // Dry-run patch should not trigger auto-verify compile; verified patch should not trigger duplicate compile
  assert.equal(res.steps.filter((s) => s.toolName === "compile_active_sketch").length, 0);
  assert.equal(res.steps[2].title, "Validated patch (dry-run) for radio_manager.cpp");
  assert.ok(capturedToolMessages.every((m) => typeof m.ok === "boolean" && typeof m.summary === "string" && typeof m.data === "object"));
});

test("runAutonomousAgentLoop injects persisted compile state into the next run", async () => {
  let systemPrompt = "";
  const snapshot = {
    sketchDir: "/tmp/sketch_persist",
    fqbn: "esp32:esp32:esp32cam",
    success: false,
    source: "compile",
    updatedAtMs: Date.UTC(2026, 0, 1),
    elapsedMs: 42,
    report: {
      success: false,
      rawErrorCount: 1,
      rawWarningCount: 0,
      diagnostics: [
        {
          severity: "error",
          file: "main.ino",
          line: 12,
          column: 5,
          message: "expected ';' before '}'",
        },
      ],
      summary: "1 error",
    },
    stdoutTail: "",
    stderrTail: "main.ino:12:5: error: expected ';' before '}'",
  };

  const result = await runLoopWithDefaults(
    {
      userGoal: "continue fixing the build",
      sketchDir: "/tmp/sketch_persist",
      fqbn: "esp32:esp32:esp32cam",
      maxSteps: 1,
    },
    {
      loadCompileState: async () => snapshot,
      callModel: async (messages) => {
        systemPrompt = String(messages[0]?.content || "");
        return {
          ok: true,
          toolCalls: [{ id: "c1", name: "list_workspace_files", arguments: {} }],
        };
      },
      runTool: async () => createToolResult("list_workspace_files", { files: ["main.ino"] }),
    }
  );

  assert.ok(systemPrompt.includes("Previous compile state"));
  assert.ok(systemPrompt.includes("main.ino:12:5"));
  assert.equal(result.progress?.compileState, "failed");
  assert.ok(result.finalReply.includes("main.ino"));
  assert.ok(!result.finalReply.includes("Not compiled yet"));
});

test("partial Failing Source Range is replaced by full active file on Turn 1 without duplicate lines", async () => {
  const fullCode = Array.from({ length: 80 }, (_, i) => `int line_${i + 1} = ${i + 1};`).join("\n");
  const partialPack = [
    "## 1. Exact Diagnostics",
    "1. [Error] main.ino:59:10: 'class EEPROMClass' has no member named 'update'",
    "",
    "## 2. Failing Source Range",
    "- `main.ino` (lines 55-62):",
    "```cpp",
    ">>   59 | int line_59 = 59;",
    "```",
    "",
    "## 3b. Actual Available Members (Resolved Library)",
    "- `EEPROMClass` has NO `update`",
  ].join("\n");

  let capturedUserMsg = "";
  let capturedTools = [];
  const res = await runLoopWithDefaults(
    {
      userGoal: `Fix compiler error.\n\nPreflight declarations below are authoritative.\n\n${partialPack}`,
      activeFileName: "main.ino",
      currentCode: fullCode,
      capability: {
        supportsNativeTools: true,
        contextWindow: 1_000_000,
        maxOutputTokens: 8192,
        smallModelMode: false,
        rateLimitProfile: "free_standard",
      },
    },
    {
      callModel: async (msgs, _sig, _pref, allowedTools) => {
        capturedUserMsg = String(msgs[1]?.content || "");
        capturedTools = allowedTools || [];
        return { ok: true, reply: "Board mismatch — switch to Arduino Uno?" };
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.ok(capturedUserMsg.includes("Active editor buffer (main.ino):"));
  assert.ok(capturedUserMsg.includes("int line_1 = 1;"));
  assert.ok(capturedUserMsg.includes("int line_80 = 80;"));
  assert.ok(!capturedUserMsg.includes("## 2. Failing Source Range"));
  assert.equal(capturedUserMsg.split("int line_59 = 59;").length - 1, 1);
  assert.deepEqual(capturedTools, [
    "apply_patch",
    "compile_active_sketch",
    "read_file",
    "search_and_install_library",
    "set_target_board",
  ]);
});
