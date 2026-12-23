// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PROVIDER_CONFIG,
  callClaude,
  callGemini,
  callOpenAiCompatible,
  estimateCostUsd,
} from "./providers.mjs";
import { SCENARIOS } from "./scenarios.mjs";
import { executeLocalTool, resolveSafeWorkspacePath, runCompile } from "./tools.mjs";

export function parseArgs(argv) {
  const opts = {
    confirmLive: false,
    provider: "",
    model: "",
    fqbn: "",
    sketchEval: "",
    noCompile: false,
    maxSteps: 8,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--confirm-live") opts.confirmLive = true;
    else if (arg === "--no-compile") opts.noCompile = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--provider" && argv[i + 1]) opts.provider = argv[++i];
    else if (arg === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (arg === "--fqbn" && argv[i + 1]) opts.fqbn = argv[++i];
    else if (arg === "--sketch-eval" && argv[i + 1]) opts.sketchEval = argv[++i];
    else if (arg === "--max-steps" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) opts.maxSteps = parsed;
    } else {
      throw new Error(`Unknown or incomplete flag: ${arg}`);
    }
  }
  return opts;
}

function normalizeProvider(raw) {
  const lower = (raw || "").trim().toLowerCase();
  if (!lower) return "";
  if (lower === "anthropic") return "claude";
  if (lower === "google") return "gemini";
  if (PROVIDER_CONFIG[lower]) return lower;
  throw new Error(
    `Unsupported provider '${raw}'. Expected one of: groq, gemini, claude, openai.`
  );
}

export function resolveProviderAndKey(requestedProvider) {
  const explicit = normalizeProvider(requestedProvider);
  if (explicit) {
    const cfg = PROVIDER_CONFIG[explicit];
    const apiKey = (process.env[cfg.envKey] || "").trim();
    if (!apiKey) {
      throw new Error(`Missing ${cfg.envKey} for provider '${explicit}'.`);
    }
    return { provider: explicit, apiKey, cfg };
  }
  for (const [provider, cfg] of Object.entries(PROVIDER_CONFIG)) {
    const apiKey = (process.env[cfg.envKey] || "").trim();
    if (apiKey) return { provider, apiKey, cfg };
  }
  throw new Error(
    "No live provider API key found. Set one of GROQ_API_KEY, GEMINI_API_KEY, ANTHROPIC_API_KEY, or OPENAI_API_KEY."
  );
}

export function printOptInInstructions() {
  console.log(
    [
      "FlashCode Live Agent Eval Runner (opt-in only)",
      "",
      "Live evals make real HTTP requests to paid LLM APIs and will NOT run without explicit confirmation.",
      "Pass --confirm-live or set FLASHCODE_LIVE_EVAL=1 to execute:",
      "",
      "  FLASHCODE_LIVE_EVAL=1 GEMINI_API_KEY=... npm run eval:live",
      "  node scripts/liveAgentEval.mjs --confirm-live --provider groq --no-compile",
      "",
      "Options:",
      "  --confirm-live            Required (or FLASHCODE_LIVE_EVAL=1) to call live APIs",
      "  --provider <id>           groq | gemini | claude | openai (auto-detected from env if omitted)",
      "  --model <id>              Override default model ID for the provider",
      "  --fqbn <fqbn>             Override board FQBN for all scenarios",
      "  --sketch-eval <name>      Run only the named scenario (or comma-separated names)",
      "  --no-compile              Skip arduino-cli compile even if arduino-cli is installed",
      "  --max-steps <n>           Maximum turns per scenario (default: 8)",
      "",
      "Scenarios:",
      ...SCENARIOS.map((s) => `  - ${s.name}: ${s.description}`),
    ].join("\n")
  );
}

export async function runScenario(scenario, runtime) {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), `flashcode-live-${scenario.name}-`));
  const fqbn = runtime.fqbnOverride || scenario.defaultFqbn;
  for (const [relPath, fileContent] of Object.entries(scenario.files)) {
    const abs = resolveSafeWorkspacePath(workspaceDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, fileContent, "utf8");
  }

  const systemPrompt = [
    "You are Flash, an embedded systems Arduino/C++ engineering agent.",
    `Target board FQBN: ${fqbn}`,
    `Workspace files: ${Object.keys(scenario.files).join(", ")}`,
    "Use the provided tools to inspect files as needed and fix the issue with `apply_patch`.",
    runtime.compileEnabled
      ? "Verify your fix by passing `verify: true` to `apply_patch` or calling `compile_active_sketch`."
      : "Once all edits are applied cleanly, provide a concise final summary.",
  ].join("\n");

  const ctx = { workspaceDir, fqbn, compileEnabled: runtime.compileEnabled, lastCompile: null };
  const totals = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
  let steps = 0;
  let errorMessage = "";
  const startedAt = Date.now();

  const history =
    runtime.protocol === "gemini"
      ? [{ role: "user", parts: [{ text: scenario.prompt }] }]
      : [{ role: "user", content: scenario.prompt }];

  try {
    for (let turn = 0; turn < runtime.maxSteps; turn++) {
      steps++;
      let turnRes;
      if (runtime.protocol === "openai") {
        turnRes = await callOpenAiCompatible({
          url: runtime.cfg.url,
          apiKey: runtime.apiKey,
          model: runtime.model,
          systemPrompt,
          messages: history,
        });
      } else if (runtime.protocol === "gemini") {
        turnRes = await callGemini({
          apiKey: runtime.apiKey,
          model: runtime.model,
          systemPrompt,
          contents: history,
        });
      } else {
        turnRes = await callClaude({
          url: runtime.cfg.url,
          apiKey: runtime.apiKey,
          model: runtime.model,
          systemPrompt,
          messages: history,
        });
      }

      totals.promptTokens += turnRes.usage.promptTokens;
      totals.completionTokens += turnRes.usage.completionTokens;
      totals.cachedTokens += turnRes.usage.cachedTokens;
      history.push(turnRes.assistantHistoryMessage);

      if (turnRes.toolCalls.length === 0) break;

      if (runtime.protocol === "openai") {
        for (const tc of turnRes.toolCalls) {
          history.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(executeLocalTool(tc.name, tc.args, ctx)) });
        }
      } else if (runtime.protocol === "gemini") {
        history.push({
          role: "user",
          parts: turnRes.toolCalls.map((tc) => ({
            functionResponse: { name: tc.name, response: { result: executeLocalTool(tc.name, tc.args, ctx) } },
          })),
        });
      } else {
        history.push({
          role: "user",
          content: turnRes.toolCalls.map((tc) => ({
            type: "tool_result",
            tool_use_id: tc.id,
            content: JSON.stringify(executeLocalTool(tc.name, tc.args, ctx)),
          })),
        });
      }
    }

    const verifyErrors = scenario.verify(workspaceDir);
    if (runtime.compileEnabled && (!ctx.lastCompile || !ctx.lastCompile.success)) {
      const comp = runCompile(workspaceDir, fqbn, true);
      if (!comp.success) verifyErrors.push(`compile failed: ${comp.stderr.split("\n")[0] || "error"}`);
    }
    errorMessage = verifyErrors.join("; ");
    return {
      name: scenario.name,
      passed: verifyErrors.length === 0,
      steps,
      latencyMs: Date.now() - startedAt,
      ...totals,
      costUsd: estimateCostUsd(runtime.provider, runtime.model, totals),
      error: errorMessage,
    };
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err);
    return {
      name: scenario.name,
      passed: false,
      steps,
      latencyMs: Date.now() - startedAt,
      ...totals,
      costUsd: estimateCostUsd(runtime.provider, runtime.model, totals),
      error: errorMessage,
    };
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
}
