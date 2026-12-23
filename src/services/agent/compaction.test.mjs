// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { compactMessagesForModel } from "./transcript.ts";
import { compactToolOutputForModel } from "./toolOutput.ts";
import { computeContextBudgetChars, fitMessagesToRequestBudget } from "./budget.ts";
import { CORE_DEFAULT_TOOLS } from "./toolPolicy.ts";
import { getModelCapabilityProfile } from "../providerAdapters/capabilities.ts";
import { validateChatPayloadBeforeSend } from "../providerAdapters/validation.ts";

test("fitMessagesToRequestBudget keeps free_fast Groq requests under 8000 TPM including tools", () => {
  const capability = getModelCapabilityProfile(
    "groq",
    "openai/gpt-oss-120b",
    "https://api.groq.com/openai/v1"
  );
  const messages = [
    { role: "system", content: "You are Flash, an embedded systems agent." },
    { role: "user", content: `Fix the sketch.\n${"x".repeat(10_000)}` },
  ];
  const fit = fitMessagesToRequestBudget({
    capability,
    messages,
    maxTokens: 4096,
    enableTools: true,
    allowedTools: [...CORE_DEFAULT_TOOLS],
  });
  assert.equal(fit.requestLimit, 8_000);
  assert.ok(fit.maxTokens < 4096, "maxTokens should shrink to stay under TPM budget");
  assert.ok(fit.estimatedTokens <= 8_000);
  const validation = validateChatPayloadBeforeSend({
    providerId: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    messages: fit.messages,
    maxTokens: fit.maxTokens,
    enableTools: true,
    allowedTools: [...CORE_DEFAULT_TOOLS],
  });
  assert.equal(validation.ok, true, validation.ok ? "" : validation.error);
});

test("compactToolOutputForModel strips bulky edit payloads but preserves compiler library/version tables", () => {
  const editOut = compactToolOutputForModel("propose_file_edit", {
    path: "radio_manager.cpp",
    applied: false,
    staged: true,
    originalContent: "A".repeat(4000),
    newContent: "B".repeat(4000),
    summary: "Updated radio begin call",
  });
  assert.equal(editOut.originalContent, undefined);
  assert.equal(editOut.newContent, undefined);
  assert.equal(editOut.summary, "Updated radio begin call");

  const compileOut = compactToolOutputForModel("compile_active_sketch", {
    success: false,
    stderr: "radio_manager.cpp:47: error: bad call\nUsed library Version Path\nWiFi 4.0.0 /path\nUsed platform Version Path",
    stdout: "ok",
  });
  assert.ok(String(compileOut.stderr).includes("radio_manager.cpp:47"));
  // Installed library name/version/path is exactly the context needed to fix API mismatches.
  assert.ok(String(compileOut.stderr).includes("Used library"));
  assert.ok(String(compileOut.stderr).includes("WiFi 4.0.0"));
  assert.ok(String(compileOut.stderr).includes("Used platform"));
});

test("compactToolOutputForModel reads Rust camelCase stdoutTail/memorySummary", () => {
  const compileOut = compactToolOutputForModel("compile_active_sketch", {
    success: true,
    stderr: "",
    stdoutTail: "Sketch uses 12345 bytes (5%)",
    memorySummary: { flashUsed: 12345, flashTotal: 256000 },
  });
  assert.equal(compileOut.stdoutTail, "Sketch uses 12345 bytes (5%)");
  assert.deepEqual(compileOut.memorySummary, { flashUsed: 12345, flashTotal: 256000 });
  assert.equal(compileOut.memory, undefined);
  assert.equal(compileOut.stdout, undefined);
});

test("compactMessagesForModel compacts old tool results while preserving recent turns", () => {
  const bigToolContent = "X".repeat(6000);
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "fix bug" },
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", arguments: {} }] },
    { role: "tool", toolCallId: "1", toolName: "read_file", content: bigToolContent },
    { role: "assistant", content: "", toolCalls: [{ id: "2", name: "read_file", arguments: {} }] },
    { role: "tool", toolCallId: "2", toolName: "read_file", content: "recent line" },
  ];
  const compacted = compactMessagesForModel(msgs, 1500);
  assert.ok(compacted[3].content.includes("compacted"));
  assert.equal(compacted[5].content, "recent line");
});

test("compactMessagesForModel at tiny budgets never leaves orphan tool messages or split pairs", () => {
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "goal" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "c1", name: "read_file", arguments: { path: "a.ino" } },
        { id: "c2", name: "read_file", arguments: { path: "b.ino" } },
      ],
    },
    { role: "tool", toolCallId: "c1", toolName: "read_file", content: "A".repeat(1200) },
    { role: "tool", toolCallId: "c2", toolName: "read_file", content: "B".repeat(1200) },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c3", name: "find_symbol", arguments: { symbol: "SX1278::begin" } }],
    },
    { role: "tool", toolCallId: "c3", toolName: "find_symbol", content: "C".repeat(900) },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "c4", name: "apply_patch", arguments: { path: "a.ino" } },
        { id: "c5", name: "compile_active_sketch", arguments: {} },
      ],
    },
    { role: "tool", toolCallId: "c4", toolName: "apply_patch", content: "patched" },
    { role: "tool", toolCallId: "c5", toolName: "compile_active_sketch", content: "ok" },
  ];

  for (const budget of [1, 50, 200, 400, 800, 1500]) {
    const compacted = compactMessagesForModel(msgs, budget);
    const activeCallIds = new Set();
    let expectedTools = 0;

    for (const m of compacted) {
      if (m.role === "assistant" && m.toolCalls?.length) {
        assert.equal(expectedTools, 0, `budget ${budget}: previous tool calls must all be satisfied`);
        for (const tc of m.toolCalls) {
          activeCallIds.add(tc.id);
          expectedTools++;
        }
      } else if (m.role === "tool") {
        assert.ok(expectedTools > 0, `budget ${budget}: orphan tool message ${m.toolCallId}`);
        assert.ok(
          activeCallIds.has(m.toolCallId),
          `budget ${budget}: tool message ${m.toolCallId} lacks matching assistant toolCall`
        );
        activeCallIds.delete(m.toolCallId);
        expectedTools--;
      } else {
        assert.equal(expectedTools, 0, `budget ${budget}: non-tool message interrupted tool group`);
      }
    }
    assert.equal(expectedTools, 0, `budget ${budget}: dangling assistant toolCall without result`);
  }

  const tiny = compactMessagesForModel(msgs, 50);
  assert.equal(tiny[0].role, "system");
  assert.equal(tiny[1].role, "user");
  assert.equal(tiny[2].role, "assistant");
  assert.deepEqual(
    tiny[2].toolCalls.map((t) => t.id),
    ["c4", "c5"]
  );
  assert.equal(tiny[3].role, "tool");
  assert.equal(tiny[3].toolCallId, "c4");
  assert.equal(tiny[4].role, "tool");
  assert.equal(tiny[4].toolCallId, "c5");
});

test("computeContextBudgetChars scales across 16k, 32k, free_fast 131k, and 1M context windows", () => {
  assert.equal(computeContextBudgetChars(undefined), 48_000);
  assert.equal(computeContextBudgetChars({ contextWindow: 16_384, rateLimitProfile: "standard" }), 6_000);
  assert.equal(computeContextBudgetChars({ contextWindow: 32_768, rateLimitProfile: "standard" }), 6_553);
  assert.equal(computeContextBudgetChars({ contextWindow: 131_072, rateLimitProfile: "free_fast" }), 40_000);
  assert.equal(computeContextBudgetChars({ contextWindow: 1_000_000, rateLimitProfile: "free_standard" }), 120_000);
});

test("compactMessagesForModel shrinks oldest tool outputs first with target hints and stops once under budget", () => {
  const msgs = [
    { role: "system", content: "sys" },
    { role: "user", content: "fix bug" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "old_1", name: "read_file", arguments: { path: "old_file.cpp" } }],
    },
    { role: "tool", toolCallId: "old_1", toolName: "read_file", content: "A".repeat(4_000) },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "mid_2", name: "read_file", arguments: { path: "keep_me.cpp" } }],
    },
    { role: "tool", toolCallId: "mid_2", toolName: "read_file", content: "B".repeat(500) },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "new_3", name: "read_file", arguments: { path: "latest.cpp" } }],
    },
    { role: "tool", toolCallId: "new_3", toolName: "read_file", content: "C".repeat(120) },
  ];

  const compacted = compactMessagesForModel(msgs, 2_000);
  const oldParsed = JSON.parse(compacted[3].content);
  assert.equal(oldParsed.compacted, true);
  assert.equal(oldParsed.tool, "read_file");
  assert.equal(oldParsed.target, "old_file.cpp");
  assert.equal(compacted[5].content, "B".repeat(500), "mid-turn read must stay intact once budget fits");
  assert.equal(compacted[7].content, "C".repeat(120));
});
