// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DOD_THRESHOLDS,
  computeStepStats,
  evaluateDefinitionOfDone,
  formatDefinitionOfDoneReport,
} from "./agentMetrics.ts";

function run(overrides = {}) {
  return {
    name: "fixture",
    steps: 4,
    status: "completed",
    filesChanged: 1,
    compileState: "passed",
    passed: true,
    singleFileRepair: true,
    outgoingChars: 1000,
    ...overrides,
  };
}

test("computeStepStats uses nearest-rank median and p95", () => {
  const stats = computeStepStats([3, 4, 6, 10]);
  assert.equal(stats.count, 4);
  assert.equal(stats.median, 4);
  assert.equal(stats.p95, 10);
  assert.equal(stats.max, 10);

  const empty = computeStepStats([]);
  assert.deepEqual(empty, { count: 0, median: 0, p95: 0, max: 0 });
});

test("evaluateDefinitionOfDone passes when every target is met", () => {
  const report = evaluateDefinitionOfDone([
    run({ name: "a", steps: 4 }),
    run({ name: "b", steps: 6 }),
    run({ name: "c", steps: 5 }),
  ]);
  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);
  assert.equal(report.repair.median, 5);
  assert.equal(report.eval.passRate, 1);
  assert.equal(report.verification.rate, 1);
});

test("evaluateDefinitionOfDone fails when repair median or p95 exceeds the target", () => {
  const slowMedian = evaluateDefinitionOfDone([
    run({ name: "a", steps: 8 }),
    run({ name: "b", steps: 9 }),
    run({ name: "c", steps: 20 }),
  ]);
  assert.equal(slowMedian.ok, false);
  assert.ok(slowMedian.failures.some((failure) => failure.includes("median")));
  assert.ok(slowMedian.failures.some((failure) => failure.includes("p95")));
});

test("evaluateDefinitionOfDone fails when the eval pass rate or verification rate drops", () => {
  const runs = Array.from({ length: 10 }, (_, index) =>
    run({
      name: `fixture-${index}`,
      passed: index < 8,
      filesChanged: index < 2 ? 1 : 0,
      compileState: index === 0 ? "passed" : "not_run",
    })
  );
  const report = evaluateDefinitionOfDone(runs);
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((failure) => failure.includes("Eval pass rate")));
  assert.ok(report.failures.some((failure) => failure.includes("compile verification")));
});

test("formatDefinitionOfDoneReport includes the targets and per-fixture rows", () => {
  const report = evaluateDefinitionOfDone([run({ name: "radiolib", steps: 4 })]);
  const text = formatDefinitionOfDoneReport(report);
  assert.ok(text.includes("Definition-of-Done report"));
  assert.ok(text.includes(`median <= ${DEFAULT_DOD_THRESHOLDS.repairMedianMax}`));
  assert.ok(text.includes("radiolib"));
  assert.ok(text.includes("PASS"));
});
