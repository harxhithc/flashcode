// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { repairAgentTranscript, validateAgentTranscript } from "./transcript.ts";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";
import { AgentProgressTracker } from "../agentProgress/tracker.ts";
import { extractPlannerDiagnostics } from "../agentSubagents.ts";

test("validateAgentTranscript sanitizes malformed transcripts into valid ones", () => {
  const malformed = [
    { role: "system", content: "sys" },
    { role: "tool", toolCallId: "orphan_start", toolName: "read_file", content: "drop me" },
    { role: "user", content: "fix bug" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "dup", name: "read_file", arguments: { path: "a.ino" } },
        { id: "empty_name", name: "   ", arguments: {} },
        { id: "", name: "find_files", arguments: { pattern: "*.h" } },
      ],
    },
    { role: "tool", toolCallId: "dup", content: "content a" },
    { role: "tool", toolCallId: "dup", toolName: "read_file", content: "duplicate result drop me" },
    { role: "tool", toolCallId: "", toolName: "find_files", content: "found h" },
    { role: "tool", toolCallId: "orphan_mid", toolName: "read_file", content: "orphan mid" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "dup", name: "compile_active_sketch", arguments: {} }],
    },
    { role: "tool", toolCallId: "dup", content: "compiled" },
    {
      role: "assistant",
      content: "I will check next.",
      toolCalls: [{ id: "unanswered", name: "read_file", arguments: { path: "c.ino" } }],
    },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "unanswered_empty", name: "read_file", arguments: { path: "d.ino" } }],
    },
  ];

  const report = repairAgentTranscript(malformed);
  assert.ok(report.repairs.length > 0);
  const valid = validateAgentTranscript(malformed);

  const seenIds = new Set();
  for (let i = 0; i < valid.length; i++) {
    const m = valid[i];
    if (m.role === "assistant" && m.toolCalls?.length) {
      for (const tc of m.toolCalls) {
        assert.ok(tc.name.trim().length > 0, "no empty tool names");
        assert.ok(tc.id.trim().length > 0, "no empty tool call IDs");
        assert.ok(!seenIds.has(tc.id), `duplicate tool call ID ${tc.id}`);
        seenIds.add(tc.id);
      }
    }
    if (m.role === "tool") {
      assert.ok(m.toolName && m.toolName.trim().length > 0, "tool result must have toolName");
      assert.ok(m.toolCallId && m.toolCallId.trim().length > 0, "tool result must have toolCallId");
    }
  }

  // First assistant group: dup (read_file) + repaired empty-id (find_files)
  assert.equal(valid[2].role, "assistant");
  assert.equal(valid[2].toolCalls.length, 2);
  assert.equal(valid[3].role, "tool");
  assert.equal(valid[3].toolCallId, valid[2].toolCalls[0].id);
  assert.equal(valid[3].toolName, "read_file");
  assert.equal(valid[4].role, "tool");
  assert.equal(valid[4].toolCallId, valid[2].toolCalls[1].id);
  assert.equal(valid[4].toolName, "find_files");

  // Second assistant group: duplicate "dup" across turns gets a distinct ID linked to its tool result
  assert.equal(valid[5].role, "assistant");
  assert.notEqual(valid[5].toolCalls[0].id, "dup");
  assert.equal(valid[6].role, "tool");
  assert.equal(valid[6].toolCallId, valid[5].toolCalls[0].id);
  assert.equal(valid[6].toolName, "compile_active_sketch");

  // Unmatched assistant with prose keeps prose without toolCalls; empty unmatched assistant is dropped
  assert.equal(valid.length, 8);
  assert.equal(valid[7].role, "assistant");
  assert.equal(valid[7].content, "I will check next.");
  assert.equal(valid[7].toolCalls, undefined);
});

test("repairAgentTranscript preserves Gemini extraContent thought signatures", () => {
  const msgs = [
    { role: "user", content: "Fix SX1278" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "g1",
          name: "read_file",
          arguments: { path: "radio_manager.cpp" },
          extraContent: { google: { thought_signature: "opaque_sig_999" } },
        },
      ],
    },
    { role: "tool", toolCallId: "g1", toolName: "read_file", content: "{}" },
  ];
  const { messages } = repairAgentTranscript(msgs);
  assert.deepEqual(messages[1].toolCalls[0].extraContent, {
    google: { thought_signature: "opaque_sig_999" },
  });
});

test("AgentProgressTracker records evidence keys, treats empty searches as no_evidence, and tracks semantic scope", () => {
  const tracker = new AgentProgressTracker();

  const emptyFind = tracker.evaluateToolResult(
    "find_symbol",
    { symbol: "SX1278::missing", scope: "workspace" },
    true,
    { symbol: "SX1278::missing", matches: [] }
  );
  assert.equal(emptyFind.productive, false);
  assert.deepEqual(emptyFind.addedEvidenceKeys, []);

  tracker.recordSemanticCall("find_symbol", { symbol: "SX1278::missing", scope: "workspace" });
  assert.equal(
    tracker.isSemanticRepeat("find_symbol", { symbol: "sx1278::missing()", scope: "workspace" }),
    true
  );
  assert.equal(
    tracker.isSemanticRepeat("find_symbol", { symbol: "SX1278::missing", scope: "all" }),
    false,
    "widening scope from workspace to all should not be blocked"
  );

  const hitSymbol = tracker.evaluateToolResult(
    "find_symbol",
    { symbol: "SX1278::begin", scope: "all" },
    true,
    {
      symbol: "SX1278::begin",
      matches: [
        {
          file: "src/modules/SX1278/SX1278.h",
          line: 47,
          library: "RadioLib",
          libraryVersion: "8.0.0",
        },
      ],
    }
  );
  assert.equal(hitSymbol.productive, true);
  assert.ok(hitSymbol.addedEvidenceKeys.includes("symbol:SX1278::begin"));
  assert.ok(hitSymbol.addedEvidenceKeys.includes("file:src/modules/SX1278/SX1278.h@47"));
  assert.ok(hitSymbol.addedEvidenceKeys.includes("lib:RadioLib@8.0.0"));

  const readSame = tracker.evaluateToolResult(
    "read_file",
    { path: "radio_manager.cpp", start_line: 1, end_line: 60 },
    true,
    { path: "radio_manager.cpp", startLine: 1, endLine: 60, content: "int x = 0;" }
  );
  assert.equal(readSame.productive, true);
  const readRepeat = tracker.evaluateToolResult(
    "read_file",
    { path: "radio_manager.cpp", start_line: 1, end_line: 60 },
    true,
    { path: "radio_manager.cpp", startLine: 1, endLine: 60, content: "int x = 0;" }
  );
  assert.equal(readRepeat.productive, false);
});

test("AgentProgressTracker seeds pasted compiler errors from userGoal and preserves compile check budget", async () => {
  const pastedGoal = [
    "/home/user/sketch/radio_manager.cpp:47:29: error: no matching function for call to 'SX1278::begin(double, double)'",
    "fix the code",
  ].join("\n");

  const diags = extractPlannerDiagnostics(pastedGoal);
  assert.equal(diags.length, 1);

  const tracker = new AgentProgressTracker();
  tracker.seedInitialDiagnostics(diags);
  assert.equal(tracker.compileState, "failed");
  assert.ok(tracker.diagnostics[0].includes("SX1278::begin"));

  // First live check matching the seeded error must not increment unchangedDiagnosticCount
  const firstCheck = tracker.evaluateToolResult("compile_active_sketch", {}, true, {
    success: false,
    stderr: "/home/user/sketch/radio_manager.cpp:47:29: error: no matching function for call to 'SX1278::begin(double, double)'",
  });
  assert.equal(firstCheck.unchangedDiagnostic, false);
  assert.equal(tracker.unchangedDiagnosticCount, 0);

  // Run that stops before any compile tool runs still surfaces seeded diagnostics
  const stoppedRun = await runLoopWithDefaults(
    {
      userGoal: pastedGoal,
      sketchDir: "/tmp/sketch_seeded",
      maxSteps: 1,
    },
    {
      callModel: async () => ({
        ok: true,
        toolCalls: [{ id: "c1", name: "list_workspace_files", arguments: {} }],
      }),
      runTool: async () => createToolResult("list_workspace_files", { files: ["radio_manager.cpp"] }),
    }
  );
  assert.equal(stoppedRun.status, "max_steps_reached");
  assert.equal(stoppedRun.progress?.compileState, "failed");
  assert.ok(stoppedRun.finalReply.includes("SX1278::begin"));
  assert.ok(!stoppedRun.finalReply.includes("None observed"));
  assert.ok(!stoppedRun.finalReply.includes("Not compiled yet"));
});

test("AgentProgressTracker treats persisted compile state as a baseline, not new progress", () => {
  const stderr = "main.ino:12:5: error: expected ';' before '}'";
  const tracker = new AgentProgressTracker();
  tracker.seedPreviousCompileState({
    compileState: "failed",
    diagnostics: [stderr],
    stderr,
  });
  assert.equal(tracker.compileState, "failed");
  assert.deepEqual(tracker.diagnostics, [stderr]);

  // An identical compile from the previous run must count as unchanged.
  const check = tracker.evaluateToolResult("compile_active_sketch", {}, true, {
    success: false,
    stderr,
  });
  assert.equal(check.unchangedDiagnostic, true);
  assert.equal(tracker.unchangedDiagnosticCount, 1);
});
