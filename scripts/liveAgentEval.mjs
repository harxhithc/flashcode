#!/usr/bin/env node
// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

/**
 * Opt-in live LLM evaluation benchmark runner for FlashCode Arduino/C++ repair tasks.
 *
 * Strictly opt-in: refuses to hit any paid/external API unless `--confirm-live`
 * is passed or `FLASHCODE_LIVE_EVAL=1` is set in the environment.
 */

import {
  parseArgs,
  printOptInInstructions,
  resolveProviderAndKey,
  runScenario,
} from "./live-agent-eval/runner.mjs";
import { SCENARIOS } from "./live-agent-eval/scenarios.mjs";
import { printSummaryTable } from "./live-agent-eval/summary.mjs";
import { checkArduinoCliAvailable } from "./live-agent-eval/tools.mjs";

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printOptInInstructions();
    return;
  }

  const confirmed = opts.confirmLive || process.env.FLASHCODE_LIVE_EVAL === "1";
  if (!confirmed) {
    printOptInInstructions();
    return;
  }

  const { provider, apiKey, cfg } = resolveProviderAndKey(opts.provider);
  const model = opts.model.trim() || cfg.defaultModel;
  const compileEnabled = !opts.noCompile && checkArduinoCliAvailable();

  let selectedScenarios = SCENARIOS;
  if (opts.sketchEval.trim()) {
    const requested = new Set(
      opts.sketchEval
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    selectedScenarios = SCENARIOS.filter((s) => requested.has(s.name));
    if (selectedScenarios.length === 0) {
      throw new Error(
        `No matching scenario for --sketch-eval='${opts.sketchEval}'. Available: ${SCENARIOS.map(
          (s) => s.name
        ).join(", ")}`
      );
    }
  }

  if (!opts.noCompile && !compileEnabled) {
    console.log("[eval:live] arduino-cli not found; falling back to --no-compile mode.");
  }

  const runtime = {
    provider,
    apiKey,
    cfg,
    protocol: cfg.protocol,
    model,
    fqbnOverride: opts.fqbn.trim(),
    compileEnabled,
    maxSteps: opts.maxSteps,
  };

  const results = [];
  for (const scenario of selectedScenarios) {
    console.log(`[eval:live] Running ${scenario.name} (${provider}/${model})...`);
    const res = await runScenario(scenario, runtime);
    results.push(res);
  }

  printSummaryTable(results, runtime);
  if (results.some((r) => !r.passed)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[eval:live] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
