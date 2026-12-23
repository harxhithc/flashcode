// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

/** Definition-of-Done evaluation metrics for the agent harness. */

export interface EvalRunMetric {
  name: string;
  steps: number;
  status: string;
  filesChanged: number;
  compileState: string;
  passed: boolean;
  singleFileRepair: boolean;
  /** Review-mode runs stage diffs and defer compile until approval. */
  deferredCompile?: boolean | undefined;
  outgoingChars?: number | undefined;
}

export interface StepStats {
  count: number;
  median: number;
  p95: number;
  max: number;
}

/** Nearest-rank percentile over an ascending-sorted array. */
export function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, p));
  const rank = Math.ceil(clamped * sortedAsc.length);
  return sortedAsc[Math.min(sortedAsc.length - 1, Math.max(0, rank - 1))] ?? 0;
}

export function computeStepStats(steps: number[]): StepStats {
  const clean = steps.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (clean.length === 0) {
    return { count: 0, median: 0, p95: 0, max: 0 };
  }
  return {
    count: clean.length,
    median: percentile(clean, 0.5),
    p95: percentile(clean, 0.95),
    max: clean[clean.length - 1]!,
  };
}

export interface DefinitionOfDoneThresholds {
  repairMedianMax: number;
  repairP95Max: number;
  evalPassRateMin: number;
  verificationRateMin: number;
}

export const DEFAULT_DOD_THRESHOLDS: DefinitionOfDoneThresholds = {
  repairMedianMax: 6,
  repairP95Max: 12,
  evalPassRateMin: 0.9,
  verificationRateMin: 0.95,
};

export interface DefinitionOfDoneReport {
  ok: boolean;
  failures: string[];
  thresholds: DefinitionOfDoneThresholds;
  repair: StepStats;
  eval: {
    total: number;
    passed: number;
    passRate: number;
  };
  verification: {
    patchedRuns: number;
    verifiedRuns: number;
    rate: number;
  };
  /** Per-fixture rows, sorted by name, for CI artifacts. */
  runs: Array<{
    name: string;
    steps: number;
    status: string;
    filesChanged: number;
    compileState: string;
    passed: boolean;
    singleFileRepair: boolean;
    deferredCompile: boolean;
    outgoingChars: number;
  }>;
}

function pct(value: number): string {
  return `${Math.round(value * 1000) / 10}%`;
}

export function evaluateDefinitionOfDone(
  runs: EvalRunMetric[],
  thresholds: DefinitionOfDoneThresholds = DEFAULT_DOD_THRESHOLDS
): DefinitionOfDoneReport {
  const repairSteps = runs
    .filter((run) => run.singleFileRepair && run.steps > 0)
    .map((run) => run.steps);
  const repair = computeStepStats(repairSteps);

  const total = runs.length;
  const passed = runs.filter((run) => run.passed).length;
  const passRate = total > 0 ? passed / total : 0;

  // Review-mode runs defer compile until approval, so exclude them from patched runs.
  const patched = runs.filter((run) => run.filesChanged > 0 && !run.deferredCompile);
  const verified = patched.filter((run) => run.compileState !== "not_run");
  const verificationRate = patched.length > 0 ? verified.length / patched.length : 1;

  const failures: string[] = [];
  if (repair.count > 0) {
    if (repair.median > thresholds.repairMedianMax) {
      failures.push(
        `Single-file repair median ${repair.median} steps exceeds ${thresholds.repairMedianMax}.`
      );
    }
    if (repair.p95 > thresholds.repairP95Max) {
      failures.push(
        `Single-file repair p95 ${repair.p95} steps exceeds ${thresholds.repairP95Max}.`
      );
    }
  }
  if (total > 0 && passRate < thresholds.evalPassRateMin) {
    failures.push(
      `Eval pass rate ${pct(passRate)} (${passed}/${total}) is below ${pct(thresholds.evalPassRateMin)}.`
    );
  }
  if (patched.length > 0 && verificationRate < thresholds.verificationRateMin) {
    failures.push(
      `Post-patch compile verification ${pct(verificationRate)} (${verified.length}/${patched.length}) is below ${pct(thresholds.verificationRateMin)}.`
    );
  }

  return {
    ok: failures.length === 0,
    failures,
    thresholds,
    repair,
    eval: { total, passed, passRate },
    verification: {
      patchedRuns: patched.length,
      verifiedRuns: verified.length,
      rate: verificationRate,
    },
    runs: [...runs]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((run) => ({
        name: run.name,
        steps: run.steps,
        status: run.status,
        filesChanged: run.filesChanged,
        compileState: run.compileState,
        passed: run.passed,
        singleFileRepair: run.singleFileRepair,
        deferredCompile: Boolean(run.deferredCompile),
        outgoingChars: run.outgoingChars ?? 0,
      })),
  };
}

export function formatDefinitionOfDoneReport(report: DefinitionOfDoneReport): string {
  const lines = [
    "Agent harness Definition-of-Done report",
    `- Single-file repair steps: median ${report.repair.median}, p95 ${report.repair.p95}, max ${report.repair.max} (n=${report.repair.count}; targets median <= ${report.thresholds.repairMedianMax}, p95 <= ${report.thresholds.repairP95Max})`,
    `- Eval fixtures: ${report.eval.passed}/${report.eval.total} passed (${pct(report.eval.passRate)}; target >= ${pct(report.thresholds.evalPassRateMin)})`,
    `- Post-patch compile verification: ${report.verification.verifiedRuns}/${report.verification.patchedRuns} (${pct(report.verification.rate)}; target >= ${pct(report.thresholds.verificationRateMin)})`,
  ];
  for (const run of report.runs) {
    lines.push(
      `  - ${run.passed ? "PASS" : "FAIL"} ${run.name}: ${run.steps} step(s), ${run.filesChanged} file(s), compile=${run.compileState}, payloadChars=${run.outgoingChars}`
    );
  }
  if (!report.ok) {
    lines.push("FAILED targets:");
    for (const failure of report.failures) lines.push(`  - ${failure}`);
  }
  return lines.join("\n");
}
