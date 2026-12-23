// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

export function printSummaryTable(results, runtime) {
  console.log(
    `\nLive Eval Summary — provider=${runtime.provider} model=${runtime.model} compile=${
      runtime.compileEnabled ? "on" : "off"
    }\n`
  );
  const rows = results.map((r) => ({
    Scenario: r.name,
    "pass@1": r.passed ? "PASS" : "FAIL",
    Steps: r.steps,
    "Latency (ms)": r.latencyMs,
    PromptTok: r.promptTokens,
    CompTok: r.completionTokens,
    CachedTok: r.cachedTokens,
    "Est. USD": `$${r.costUsd.toFixed(4)}`,
    Notes: r.error ? r.error.slice(0, 60) : "",
  }));
  console.table(rows);

  const passedCount = results.filter((r) => r.passed).length;
  const totalCost = results.reduce((sum, r) => sum + r.costUsd, 0);
  const totalMs = results.reduce((sum, r) => sum + r.latencyMs, 0);
  console.log(
    `Totals: ${passedCount}/${results.length} passed (${Math.round(
      (passedCount / Math.max(1, results.length)) * 100
    )}%) | wall=${totalMs}ms | estCost=$${totalCost.toFixed(4)}`
  );
}
