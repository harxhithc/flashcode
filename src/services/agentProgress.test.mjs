// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { computeDiagnosticsHash } from "./agentProgress/hashing.ts";
import { describeSemanticLookup } from "./agentProgress/semanticLookup.ts";
import {
  buildCompactResumeSummary,
  formatActionableRunSummary,
  formatCompletedRunOutcome,
  formatPreviousCompileStateContext,
} from "./agentProgress/summaries.ts";
import { AgentProgressTracker } from "./agentProgress/tracker.ts";
import { buildContinueContext } from "./agentProgress/workingMemory.ts";

test("describeSemanticLookup normalizes equivalent lookups and scopes", () => {
  const symA = describeSemanticLookup("find_symbol", { symbol: "Serial.begin()" });
  const symB = describeSemanticLookup("find_symbol", { symbol: "  serial.begin  " });
  assert.deepEqual(symA, symB);
  assert.equal(symA?.scope, "all");

  const searchA = describeSemanticLookup("search_workspace", { query: "Wire begin" });
  const searchB = describeSemanticLookup("search_workspace", { query: "begin, wire!" });
  assert.deepEqual(searchA, searchB);

  assert.equal(describeSemanticLookup("apply_patch", { path: "sketch.ino" }), null);
});

test("computeDiagnosticsHash produces stable hashes for equivalent diagnostics", () => {
  const a = computeDiagnosticsHash(
    [{ severity: "error", file: "src\\main.cpp", line: 12, message: "foo  bar" }],
    undefined,
    false
  );
  const b = computeDiagnosticsHash(
    [{ severity: "error", file: "./src/main.cpp", line: 12, message: "FOO BAR" }],
    undefined,
    false
  );
  assert.equal(a.hash, b.hash);
  assert.equal(a.lines.length, 1);

  const clean = computeDiagnosticsHash([], "", true);
  assert.equal(clean.hash, "diag:clean");
  assert.deepEqual(clean.lines, []);
});

test("AgentProgressTracker tracks evidence, semantic repeats, edits, and unchanged diagnostics", () => {
  const tracker = new AgentProgressTracker();
  assert.equal(tracker.isSemanticRepeat("find_symbol", { symbol: "Foo", scope: "workspace" }), false);
  tracker.recordSemanticCall("find_symbol", { symbol: "Foo", scope: "workspace" });
  assert.equal(tracker.isSemanticRepeat("find_symbol", { symbol: "Foo", scope: "workspace" }), true);
  assert.equal(tracker.isSemanticRepeat("find_symbol", { symbol: "Foo", scope: "libraries" }), false);
  tracker.recordSemanticCall("find_symbol", { symbol: "Foo", scope: "libraries" });
  assert.equal(tracker.isSemanticRepeat("find_symbol", { symbol: "Foo", scope: "all" }), true);
  tracker.recordSemanticRepeatSkipped();

  const readRes = tracker.evaluateToolResult("read_file", { path: "sketch.ino" }, true, {
    path: "sketch.ino",
    content: "void setup() {}",
  });
  assert.equal(readRes.productive, true);

  const dupRead = tracker.evaluateToolResult("read_file", { path: "sketch.ino" }, true, {
    path: "sketch.ino",
    content: "void setup() {}",
  });
  assert.equal(dupRead.productive, false);

  const patchRes = tracker.evaluateToolResult("apply_patch", { path: "sketch.ino" }, true, {
    path: "sketch.ino",
    applied: true,
    verification: {
      compiled: true,
      success: false,
      diagnostics: [{ severity: "error", file: "sketch.ino", line: 3, message: "missing ';'" }],
    },
  });
  assert.equal(patchRes.productive, true);
  assert.equal(patchRes.changedFile, "sketch.ino");
  assert.equal(patchRes.unchangedDiagnostic, false);

  const sameDiag = tracker.evaluateToolResult("get_compile_diagnostics", {}, true, {
    success: false,
    diagnostics: [{ severity: "error", file: "sketch.ino", line: 3, message: "missing ';'" }],
  });
  assert.equal(sameDiag.unchangedDiagnostic, true);
  assert.equal(tracker.unchangedDiagnosticCount, 1);

  tracker.recordTurnOutcome(false);
  assert.equal(tracker.noEvidenceStreak, 1);
  tracker.recordTurnOutcome(true);
  assert.equal(tracker.noEvidenceStreak, 0);

  const snap = tracker.snapshot();
  assert.equal(snap.repeatedSemanticCallCount, 1);
  assert.deepEqual(snap.filesChanged, ["sketch.ino"]);
  assert.equal(snap.compileState, "failed");
});

test("summaries and buildContinueContext preserve atomic tool groups and digests", () => {
  const tracker = new AgentProgressTracker();
  tracker.seedPreviousCompileState({
    compileState: "failed",
    diagnostics: ["sketch.ino:4: error: undeclared"],
    stderr: "sketch.ino:4: error: undeclared",
  });
  const metrics = tracker.snapshot();
  const actionable = formatActionableRunSummary({
    reason: "max_steps_reached",
    maxSteps: 10,
    autonomyMode: "review",
    metrics,
    pendingDiffCount: 1,
  });
  assert.match(actionable, /maximum limit of 10 agent steps/);

  const outcome = formatCompletedRunOutcome({
    metrics: { ...metrics, filesChanged: ["sketch.ino"], compileState: "passed", diagnostics: [] },
    autonomyMode: "auto",
    pendingDiffCount: 0,
  });
  assert.match(outcome, /Updated sketch\.ino/);
  assert.match(outcome, /Compile result:\*\* Passed/);

  const resume = buildCompactResumeSummary({
    userGoal: "Fix compile error",
    metrics,
    autonomyMode: "auto",
    pendingDiffCount: 0,
  });
  assert.match(resume, /Original goal: Fix compile error/);

  const prevCtx = formatPreviousCompileStateContext(
    {
      sketchDir: "/tmp/s",
      fqbn: "arduino:avr:uno",
      success: false,
      source: "cli",
      updatedAtMs: 1700000000000,
      elapsedMs: 100,
      report: {
        success: false,
        rawErrorCount: 1,
        rawWarningCount: 0,
        diagnostics: [{ severity: "error", file: "s.ino", line: 2, message: "boom" }],
        summary: "1 error",
      },
      stdoutTail: "",
      stderrTail: "",
    },
    "esp32:esp32:esp32"
  );
  assert.match(prevCtx, /FAILED/);
  assert.match(prevCtx, /different target/);

  const continued = buildContinueContext({
    resumeSummary: resume,
    maxTailGroups: 1,
    historyMessages: [
      { role: "system", content: "sys" },
      { role: "user", content: "[PINNED_REPAIR_CONTEXT]\ndiag" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc1", name: "read_file", arguments: { path: "s.ino" } }],
      },
      {
        role: "tool",
        toolCallId: "tc1",
        toolName: "read_file",
        content: JSON.stringify({ ok: true, data: { path: "s.ino" } }),
      },
    ],
  });
  assert.ok(continued.some((m) => m.content.startsWith("[PREVIOUS_RUN_SUMMARY]")));
  assert.ok(continued.some((m) => m.content.startsWith("[WORKING_MEMORY]")));
  assert.ok(continued.some((m) => m.content.startsWith("[PINNED_REPAIR_CONTEXT]")));
  const lastAssistantIdx = continued.findIndex((m) => m.role === "assistant");
  assert.equal(continued[lastAssistantIdx + 1]?.role, "tool");
});
