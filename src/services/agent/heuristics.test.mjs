// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { buildAutonomousSystemPrompt } from "./prompts.ts";
import { buildContinueContext } from "../agentProgress/workingMemory.ts";
import { formatPreviousCompileStateContext } from "../agentProgress/summaries.ts";

test("system prompt advertises apply_patch in auto and review modes", () => {
  const base = {
    sketchDir: "/tmp/blink_sketch",
    activeFileName: "blink.ino",
    fqbn: "arduino:avr:uno",
    boardName: "Arduino Uno",
    maxSteps: 20,
  };
  const autoPrompt = buildAutonomousSystemPrompt({ ...base, autonomyMode: "auto" });
  assert.ok(autoPrompt.includes("apply_patch"));
  assert.ok(autoPrompt.includes("compile_active_sketch"));

  const reviewPrompt = buildAutonomousSystemPrompt({ ...base, autonomyMode: "review" });
  assert.ok(reviewPrompt.includes("apply_patch"));
  assert.ok(reviewPrompt.includes("diffed for approval"));
  assert.ok(!reviewPrompt.includes("After `propose_file_edit`, call"));

  const smallPrompt = buildAutonomousSystemPrompt({
    ...base,
    autonomyMode: "auto",
    smallModelMode: true,
    supportsNativeTools: false,
  });
  assert.ok(smallPrompt.includes("Small-model mode"));
  assert.ok(smallPrompt.includes("no native tool API"));
  assert.ok(!smallPrompt.includes("Call native tools directly"));
});

test("buildAutonomousSystemPrompt enforces Phase 2 preflight authority and action-first rules", () => {
  const prompt = buildAutonomousSystemPrompt({
    sketchDir: "/tmp/lora",
    activeFileName: "radio_manager.cpp",
    fqbn: "esp32:esp32:esp32",
    boardName: "ESP32 Dev Module",
    maxSteps: 8,
    autonomyMode: "auto",
  });
  assert.ok(prompt.includes("Preflight declarations are authoritative."));
  assert.ok(
    prompt.includes("If the compiler says no matching function, rewrite to the candidate signature")
  );
  assert.ok(prompt.includes("Do not search for a removed symbol more than once."));
  assert.ok(prompt.includes("You have enough information; act now"));
});

test("formatPreviousCompileStateContext surfaces persisted diagnostics and target mismatch", () => {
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
  const text = formatPreviousCompileStateContext(snapshot, "arduino:avr:uno");
  assert.ok(text.includes("FAILED"));
  assert.ok(text.includes("main.ino:12:5"));
  assert.ok(text.includes("different target"));
  assert.ok(text.includes("arduino:avr:uno"));
});

test("buildContinueContext emits WorkingMemory digest with files, API types, diagnostics, and failed paths", () => {
  const history = [
    { role: "user", content: "Fix RadioLib error" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "radio_manager.cpp" } }],
    },
    {
      role: "tool",
      toolCallId: "c1",
      toolName: "read_file",
      content: JSON.stringify({
        ok: true,
        data: { path: "radio_manager.cpp", content: "void setup() {}" },
      }),
    },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c2", name: "library_api", arguments: { library: "RadioLib" } }],
    },
    {
      role: "tool",
      toolCallId: "c2",
      toolName: "library_api",
      content: JSON.stringify({
        ok: true,
        data: {
          methods: [{ signature: "int16_t begin(const ConfigLoRa_t& cfg);" }],
          dependentTypes: [{ name: "ConfigLoRa_t" }],
        },
      }),
    },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c3", name: "read_file", arguments: { path: "RadioLib/src/SX1278.h" } }],
    },
    {
      role: "tool",
      toolCallId: "c3",
      toolName: "read_file",
      content: JSON.stringify({ ok: false, error: "Path not found: RadioLib/src/SX1278.h" }),
    },
  ];

  const resumed = buildContinueContext({
    historyMessages: history,
    resumeSummary: "Original goal: Fix RadioLib error\nCompile state: failed",
    maxTailGroups: 1,
  });

  const workingMem = resumed.find((m) => m.content.startsWith("[WORKING_MEMORY]"));
  assert.ok(workingMem, "expected [WORKING_MEMORY] digest message");
  assert.ok(workingMem.content.includes("radio_manager.cpp"));
  assert.ok(workingMem.content.includes("ConfigLoRa_t"));
  assert.ok(workingMem.content.includes("Path not found: RadioLib/src/SX1278.h"));
});
