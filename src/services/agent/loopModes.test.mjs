// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { compactMessagesForModel } from "./transcript.ts";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";

test("Auto mode forwards images on the initial user turn without duplicating them per tool step", async () => {
  const capturedTurns = [];
  const image = { mimeType: "image/png", dataUri: "data:image/png;base64,QUJDRA==" };
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix ESP32 wiring from this schematic",
      sketchDir: "/tmp/esp32_sketch",
      images: [image],
    },
    {
      callModel: async (messages) => {
        capturedTurns.push(messages.map((m) => ({ ...m })));
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [{ id: "t1", name: "list_workspace_files", arguments: {} }],
          };
        }
        return { ok: true, reply: "Wiring verified." };
      },
      runTool: async (toolName) =>
        createToolResult(toolName, { files: ["esp32.ino"] }, { elapsedMs: 3 }),
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(capturedTurns.length, 2);

  const initialUser = capturedTurns[0].find((m) => m.role === "user");
  assert.deepEqual(initialUser.images, [image]);

  // The image stays only on the original user message; tool results and the
  // follow-up turn must never carry base64 payloads again.
  const withImages = capturedTurns[1].filter((m) => (m.images?.length ?? 0) > 0);
  assert.equal(withImages.length, 1);
  assert.equal(withImages[0].role, "user");
  for (const msg of capturedTurns[1].filter((m) => m.role === "tool")) {
    assert.equal(msg.images, undefined);
    assert.ok(!msg.content.includes("QUJDRA=="));
  }
});

test("Auto mode aborts cleanly mid-vision call on AbortSignal", async () => {
  const controller = new AbortController();
  const result = await runLoopWithDefaults(
    {
      userGoal: "Inspect schematic",
      images: [{ mimeType: "image/png", dataUri: "data:image/png;base64,AAAA" }],
      signal: controller.signal,
    },
    {
      callModel: async () => {
        controller.abort();
        return { ok: true, toolCalls: [{ id: "t1", name: "read_file", arguments: {} }] };
      },
      runTool: async () => {
        throw new Error("must not run after abort");
      },
    }
  );
  assert.equal(result.status, "aborted");
});

test("Review mode executes XML-fallback read_file and stages multi-file diffs without auto-applying", async () => {
  const staged = [];
  const applied = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix RadioLib SX1278::begin error in radio_manager.cpp",
      sketchDir: "/tmp/lora_spotter",
      activeFileName: "lora_spotter.ino",
      autonomyMode: "review",
    },
    {
      onApplyEdit: (p, c, s) => applied.push({ p, c, s }),
      onStageDiff: (d) => staged.push(d),
      callModel: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            reply: '<flash_action type="read_file" path="radio_manager.cpp" />',
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "tc2",
                name: "propose_file_edit",
                arguments: {
                  path: "radio_manager.cpp",
                  new_content: "// updated RadioLib v8 ConfigLoRa_t call",
                  summary: "Migrate SX1278::begin to RadioLib 8 ConfigLoRa_t",
                },
              },
            ],
          };
        }
        return {
          ok: true,
          reply: "Staged RadioLib 8 migration diff for radio_manager.cpp.",
        };
      },
      runTool: async (toolName, args) => {
        if (toolName === "read_file") {
          return {
            toolName,
            success: true,
            elapsedMs: 4,
            output: { path: args.path, content: "int state = _radio.begin(433.0);" },
          };
        }
        if (toolName === "propose_file_edit") {
          assert.equal(args.auto_apply, false);
          return {
            toolName,
            success: true,
            elapsedMs: 5,
            output: {
              path: args.path,
              applied: false,
              staged: true,
              originalContent: "int state = _radio.begin(433.0);",
              newContent: args.new_content,
              summary: args.summary,
            },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(applied.length, 0);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].path, "radio_manager.cpp");
  assert.equal(result.pendingDiffs.length, 1);
});

test("auto mode auto-verifies with compile_active_sketch after apply_patch", async () => {
  const capturedSecondTurnMessages = [];
  const toolCallsSeen = [];
  const traceEvents = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Increase blink delay",
      sketchDir: "/tmp/blink",
      activeFileName: "blink.ino",
    },
    {
      onTraceEvent: (ev) => traceEvents.push(ev),
      callModel: async (msgs, _signal, preferredProviderId) => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            autoSwitchedFrom: "PrimaryProvider",
            providerName: "FallbackProvider",
            providerId: "fallback-provider",
            model: "fallback-model",
            toolCalls: [
              {
                id: "p1",
                name: "apply_patch",
                arguments: {
                  path: "blink.ino",
                  patch: "@@ -1 +1 @@\n-delay(100);\n+delay(500);",
                  summary: "Increase delay to 500ms",
                },
              },
            ],
          };
        }
        assert.equal(preferredProviderId, "fallback-provider");
        capturedSecondTurnMessages.push(...msgs);
        return { ok: true, reply: "Patched and compiled successfully." };
      },
      runTool: async (toolName, args) => {
        toolCallsSeen.push({ toolName, args });
        if (toolName === "apply_patch") {
          assert.equal(args.auto_apply, true);
          return {
            toolName,
            success: true,
            elapsedMs: 8,
            output: {
              path: args.path,
              applied: true,
              originalContent: "delay(100);",
              newContent: "delay(500);",
              summary: args.summary,
            },
          };
        }
        if (toolName === "compile_active_sketch") {
          return {
            toolName,
            success: true,
            elapsedMs: 120,
            output: {
              success: true,
              stdoutTail: "Sketch uses 924 bytes",
            },
          };
        }
        throw new Error(`Unexpected tool ${toolName}`);
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.deepEqual(
    toolCallsSeen.map((t) => t.toolName),
    ["apply_patch", "compile_active_sketch"]
  );
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0].toolName, "apply_patch");
  assert.equal(result.steps[1].toolName, "compile_active_sketch");
  assert.equal(result.steps[1].status, "success");

  const autoVerifyMsg = capturedSecondTurnMessages.find(
    (m) => m.role === "user" && m.content.includes("[AUTO_VERIFY]")
  );
  assert.ok(autoVerifyMsg, "compacted auto-verify result must be attached to messages");
  assert.ok(autoVerifyMsg.content.includes("Sketch uses 924 bytes"));

  assert.ok(traceEvents.some((e) => e.type === "run_start"));
  assert.ok(traceEvents.some((e) => e.type === "failover" && e.from === "PrimaryProvider"));
  assert.ok(traceEvents.some((e) => e.type === "tool_step" && e.autoVerify === true));
  assert.ok(traceEvents.some((e) => e.type === "run_finish" && e.status === "completed"));
});

test("set_target_board updates activeFqbn mid-run for repair context and is blocked in plan mode", async () => {
  const switchedBoards = [];
  const repairFqbns = [];
  let turn = 0;

  const res = await runLoopWithDefaults(
    {
      userGoal: "Switch to ESP32-CAM and verify",
      fqbn: "arduino:avr:uno",
      autonomyMode: "auto",
    },
    {
      onBoardSwitch: (board) => switchedBoards.push(board),
      buildRepairContext: async (_dir, fqbn) => {
        repairFqbns.push(fqbn);
        return null;
      },
      callModel: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              { id: "b1", name: "set_target_board", arguments: { fqbn: "esp32:esp32:esp32cam" } },
            ],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            toolCalls: [{ id: "c1", name: "compile_active_sketch", arguments: {} }],
          };
        }
        return { ok: true, reply: "Switched to ESP32-CAM." };
      },
      runTool: async (name) => {
        if (name === "set_target_board") {
          return createToolResult(name, {
            switched: true,
            installed: true,
            fqbn: "esp32:esp32:esp32cam",
            name: "AI Thinker ESP32-CAM",
            architecture: "esp32",
          });
        }
        return createToolResult(name, {
          success: false,
          stderr: "sketch.ino:1:1: error: sample",
        });
      },
    }
  );

  assert.equal(res.status, "completed");
  assert.deepEqual(switchedBoards, [
    { fqbn: "esp32:esp32:esp32cam", name: "AI Thinker ESP32-CAM", architecture: "esp32" },
  ]);
  assert.deepEqual(repairFqbns, ["esp32:esp32:esp32cam"]);

  const planRes = await runLoopWithDefaults(
    {
      userGoal: "Switch to ESP32-CAM",
      fqbn: "arduino:avr:uno",
      autonomyMode: "plan",
    },
    {
      callModel: async () => ({
        ok: true,
        toolCalls: [
          { id: "pb1", name: "set_target_board", arguments: { fqbn: "esp32:esp32:esp32cam" } },
          { id: "pb2", name: "set_target_board", arguments: { fqbn: "esp32:esp32:esp32cam" } },
        ],
      }),
      runTool: async () => {
        throw new Error("set_target_board must be blocked in plan mode");
      },
    }
  );
  assert.equal(planRes.status, "blocked_by_policy");
});

test("auto-enrich injects [PINNED_REPAIR_CONTEXT] on compile failure and survives compaction", async () => {
  const capturedTurn2 = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix compile error",
      fqbn: "arduino:avr:uno",
    },
    {
      buildRepairContext: async (_dir, _fqbn, rawLogs) => {
        assert.ok(rawLogs.includes("expected ';'"));
        return {
          promptContext: "Resolved blink.ino:3 missing semicolon.",
          report: {
            success: false,
            rawErrorCount: 1,
            rawWarningCount: 0,
            diagnostics: [
              {
                severity: "error",
                file: "blink.ino",
                line: 3,
                column: 10,
                message: "expected ';' before '}' token",
              },
            ],
            summary: "1 error",
          },
          includes: [{ header: "RadioLib.h", resolvedLibrary: "RadioLib", version: "7.1.2" }],
          symbols: [],
          libraries: [{ name: "RadioLib", version: "7.1.2" }],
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
        capturedTurn2.push(...msgs);
        return { ok: true, reply: "Found repair context." };
      },
      runTool: async (toolName) => ({
        toolName,
        success: true,
        elapsedMs: 50,
        output: {
          success: false,
          stderr: "blink.ino:3:10: error: expected ';' before '}' token",
        },
      }),
    }
  );

  assert.equal(result.status, "completed");
  const pinned = capturedTurn2.find((m) => m.content.startsWith("[PINNED_REPAIR_CONTEXT]"));
  assert.ok(pinned, "pinned repair context should be injected into model messages");
  assert.ok(pinned.content.includes("Resolved blink.ino:3 missing semicolon."));

  // Verify compactMessagesForModel protects index 0, index 1, and only the latest [PINNED_REPAIR_CONTEXT]
  const msgs = [
    { role: "system", content: "system prompt" },
    { role: "user", content: "initial user goal" },
    { role: "user", content: "[PINNED_REPAIR_CONTEXT]\nolder stale repair context" },
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", arguments: {} }] },
    { role: "tool", toolCallId: "1", toolName: "read_file", content: "A".repeat(4000) },
    { role: "user", content: "[PINNED_REPAIR_CONTEXT]\nlatest repair context" },
    { role: "assistant", content: "", toolCalls: [{ id: "2", name: "read_file", arguments: {} }] },
    { role: "tool", toolCallId: "2", toolName: "read_file", content: "recent tool output" },
  ];
  const compacted = compactMessagesForModel(msgs, 500);
  assert.equal(compacted[0].content, "system prompt");
  assert.equal(compacted[1].content, "initial user goal");
  assert.ok(
    !compacted.some((m) => m.content.includes("older stale repair context")),
    "older pinned repair context should be dropped when compacting"
  );
  assert.ok(
    compacted.some((m) => m.content.includes("latest repair context")),
    "latest pinned repair context must survive compaction"
  );
});

test("multi-tool turn with compile failure and read_file keeps tool results contiguous before pinned context", async () => {
  let turn = 0;
  let capturedTurn2 = [];

  const result = await runLoopWithDefaults(
    { userGoal: "Compile and inspect header" },
    {
      buildRepairContext: async () => ({
        promptContext: "Resolved missing symbol",
        report: { success: false, rawErrorCount: 1, rawWarningCount: 0, diagnostics: [], summary: "1 error" },
      }),
      callModel: async (msgs) => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              { id: "c1", name: "compile_active_sketch", arguments: {} },
              { id: "c2", name: "read_file", arguments: { path: "sketch.ino" } },
            ],
          };
        }
        capturedTurn2 = msgs;
        return { ok: true, reply: "Done." };
      },
      runTool: async (toolName) => {
        if (toolName === "compile_active_sketch") {
          return { toolName, success: true, elapsedMs: 10, output: { success: false, stderr: "error: foo" } };
        }
        return { toolName, success: true, elapsedMs: 5, output: { path: "sketch.ino", content: "void setup(){}" } };
      },
    }
  );

  assert.equal(result.status, "completed");
  const assistantIdx = capturedTurn2.findIndex((m) => m.role === "assistant" && m.toolCalls?.length === 2);
  assert.ok(assistantIdx >= 0);
  assert.equal(capturedTurn2[assistantIdx + 1].role, "tool");
  assert.equal(capturedTurn2[assistantIdx + 1].toolCallId, "c1");
  assert.equal(capturedTurn2[assistantIdx + 2].role, "tool");
  assert.equal(capturedTurn2[assistantIdx + 2].toolCallId, "c2");
  assert.equal(capturedTurn2[assistantIdx + 3].role, "user");
  assert.ok(capturedTurn2[assistantIdx + 3].content.startsWith("[PINNED_REPAIR_CONTEXT]"));
});
