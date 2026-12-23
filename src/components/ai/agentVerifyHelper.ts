// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { buildRepairContext } from "../../services/ai.ts";
import { withTimeout } from "../../services/ai/providerChat/retry.ts";
import {
  computePreflightTokenBudget,
  type ModelBudgetCapability,
} from "../../services/agent/budget.ts";
import { detectBoardFamily, extractPlatformId } from "../../services/fqbn.ts";

export const MAX_AUTO_HEAL_ATTEMPTS = 3;
const PREFLIGHT_REPAIR_TIMEOUT_MS = 2_000;

const CONTINUATION_PROMPT_RE =
  /^(?:proceed|continue|go\s+ahead|yes|yep|ok(?:ay)?|sure|do\s+it|try\s+again|resume|retry)\b[.!\s]*$/i;

/** Inherits the most recent substantive user turn when the current message is a short continuation like "proceed". */
export function resolveEffectiveUserGoal(
  text: string,
  previousTurns?: ReadonlyArray<{ role: string; content: string }>
): string {
  const trimmed = text.trim();
  if (!trimmed || !CONTINUATION_PROMPT_RE.test(trimmed) || !previousTurns?.length) {
    return trimmed;
  }
  for (let i = previousTurns.length - 1; i >= 0; i--) {
    const turn = previousTurns[i];
    if (turn?.role === "user" && turn.content.trim() && !CONTINUATION_PROMPT_RE.test(turn.content.trim())) {
      return turn.content.trim();
    }
  }
  return trimmed;
}

/** Detects missing architecture-specific headers in compiler stderr so auto-fix never rewrites code onto the wrong MCU. */
export function findCrossArchMissingHeader(
  stderr: string,
  board?: { name?: string; fqbn?: string } | null
): { header: string; suggestedFqbn: string } | null {
  const match = /([A-Za-z0-9_./-]+\.h):\s*No such file or directory/i.exec(stderr);
  const header = match?.[1]?.trim();
  if (!header) return null;
  const lower = header.toLowerCase();
  const family = detectBoardFamily(board?.fqbn || board?.name || "");
  if (lower.endsWith("esp_camera.h") && !/esp32cam/i.test(board?.fqbn || "")) {
    return { header, suggestedFqbn: "esp32:esp32:esp32cam" };
  }
  if (
    /^(?:wifi\.h|esp_wifi\.h|esp_bt\.h|esp_sleep\.h|webserver\.h|esp32servo\.h|preferences\.h)$/.test(
      lower
    ) &&
    family !== "esp32" &&
    family !== "esp32s3" &&
    family !== "esp8266"
  ) {
    return { header, suggestedFqbn: "esp32:esp32:esp32" };
  }
  if (/^esp8266(?:wifi|webserver|httpclient)\.h$/.test(lower) && family !== "esp8266") {
    return { header, suggestedFqbn: "esp8266:esp8266:nodemcuv2" };
  }
  if (/^pico\/stdlib\.h$/.test(lower) && family !== "rp2040") {
    return { header, suggestedFqbn: "rp2040:rp2040:rpipico" };
  }
  if (/^avr\/(?:io|interrupt)\.h$/.test(lower) && family !== "uno") {
    return { header, suggestedFqbn: "arduino:avr:uno" };
  }
  return null;
}

export const PREFLIGHT_AUTHORITATIVE_DIRECTIVE =
  "Preflight declarations below are authoritative. You have enough information; act now — apply the minimal patch directly instead of searching:";

const DIAGNOSTIC_PATTERNS: RegExp[] = [
  /[^\s:]+\.(?:ino|cpp|cxx|cc|c|h|hpp):\d+(?::\d+)?:\s*(?:fatal\s+)?(?:error|warning):/i,
  /^\s*(?:\d+\.\s*)?\[(?:Error|Warning)\]\s*.+?:\d+/im,
  /^\s*(?:collect2:|ld:|avr-ld:|xtensa-[^\s:]+:)?\s*(?:fatal\s+)?error:\s+\S+/im,
  /\bundefined reference to\s+['`"]?\S+/i,
  /\b(?:has no member named|no member named|no matching function for call to|was not declared in this scope|No such file or directory)\b/i,
];

/** Returns true when user text contains pasted compiler diagnostics (not already enriched). */
export function looksLikeCompilerDiagnostics(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (
    trimmed.includes("## 1. Exact Diagnostics") ||
    trimmed.includes(PREFLIGHT_AUTHORITATIVE_DIRECTIVE)
  ) {
    return false;
  }
  return DIAGNOSTIC_PATTERNS.some((re) => re.test(trimmed));
}

export function buildPreflightBackgroundContext(promptContext: string): string {
  return [PREFLIGHT_AUTHORITATIVE_DIRECTIVE, "", promptContext.trim()].join("\n");
}

export function formatCompactCompilerErrorSummary(
  boardLabel: string,
  rawErrorLogs: string
): string {
  const errorFileSet = new Set<string>();
  let errorCount = 0;
  for (const line of rawErrorLogs.split(/\r?\n/)) {
    const match = line.match(
      /([^/\\:\s]+\.(?:ino|cpp|cxx|cc|c|h|hpp)):\d+(?::\d+)?:\s*(?:fatal\s+)?error:/i
    );
    if (match?.[1]) {
      errorCount += 1;
      errorFileSet.add(match[1]);
    }
  }
  if (errorCount > 0) {
    const files = [...errorFileSet].slice(0, 3).join(", ");
    const extra = errorFileSet.size > 3 ? ` +${errorFileSet.size - 3}` : "";
    const noun = errorCount === 1 ? "error" : "errors";
    return `Fix compiler errors for ${boardLabel} — ${errorCount} ${noun} in ${files}${extra}`;
  }
  return `Fix compiler error for ${boardLabel}`;
}

export async function buildPreflightRepairPayload(params: {
  rawLogs: string;
  boardLabel?: string | undefined;
  sketchDir: string;
  fqbn?: string | null | undefined;
  smallModelMode?: boolean | undefined;
  capability?: ModelBudgetCapability | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  buildRepairContextFn?: typeof buildRepairContext | undefined;
}): Promise<{ displayText: string; backgroundContext?: string | undefined }> {
  const boardLabel = params.boardLabel || "selected target board";
  const displayText = formatCompactCompilerErrorSummary(boardLabel, params.rawLogs);
  const sketchDir = params.sketchDir.trim();
  const buildFn = params.buildRepairContextFn ?? buildRepairContext;
  const tokenBudget = params.capability
    ? computePreflightTokenBudget(params.capability)
    : params.smallModelMode
      ? 1_000
      : 1_800;
  const timeoutMs = params.timeoutMs ?? PREFLIGHT_REPAIR_TIMEOUT_MS;

  if (sketchDir) {
    try {
      const repairCtx = await withTimeout(
        buildFn(sketchDir, params.fqbn ?? null, params.rawLogs, tokenBudget),
        timeoutMs,
        () => null
      );
      if (!params.signal?.aborted && repairCtx) {
        const preResolved = repairCtx.promptContext?.trim();
        const hasDiagnostics =
          (repairCtx.report?.diagnostics?.length ?? 0) > 0 ||
          Boolean(preResolved?.includes("## 1. Exact Diagnostics"));
        if (preResolved && hasDiagnostics) {
          return {
            displayText,
            backgroundContext: buildPreflightBackgroundContext(preResolved),
          };
        }
      }
    } catch {
      // Fall back to compact error snippet below.
    }
  }

  const rawSnippet = extractCompilerErrorSnippet(params.rawLogs)
    .replace(
      /(?:[A-Za-z]:)?[^\s:]*[/\\]\.cache[/\\]flashcode[/\\]staging[/\\][^/\\]+[/\\]([^\s:]+)/g,
      "$1"
    )
    .trim()
    .slice(0, 3_000);
  if (!rawSnippet) {
    return { displayText };
  }
  return {
    displayText,
    backgroundContext: ["```text", rawSnippet, "```"].join("\n"),
  };
}

export async function enrichUserGoalWithPreflightRepair(params: {
  userText: string;
  sketchDir: string;
  fqbn?: string | null | undefined;
  smallModelMode?: boolean | undefined;
  capability?: ModelBudgetCapability | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  buildRepairContextFn?: typeof buildRepairContext | undefined;
}): Promise<string> {
  const sketchDir = params.sketchDir.trim();
  if (!sketchDir || !looksLikeCompilerDiagnostics(params.userText)) {
    return params.userText;
  }

  const buildFn = params.buildRepairContextFn ?? buildRepairContext;
  const tokenBudget = params.capability
    ? computePreflightTokenBudget(params.capability)
    : params.smallModelMode
      ? 1_000
      : 1_800;
  const timeoutMs = params.timeoutMs ?? PREFLIGHT_REPAIR_TIMEOUT_MS;

  try {
    const repairCtx = await withTimeout(
      buildFn(sketchDir, params.fqbn ?? null, params.userText, tokenBudget),
      timeoutMs,
      () => null
    );
    if (params.signal?.aborted || !repairCtx) {
      return params.userText;
    }
    const preResolved = repairCtx.promptContext?.trim();
    const hasDiagnostics =
      (repairCtx.report?.diagnostics?.length ?? 0) > 0 ||
      Boolean(preResolved?.includes("## 1. Exact Diagnostics"));
    if (!preResolved || !hasDiagnostics) {
      return params.userText;
    }
    return `${params.userText}\n\n${buildPreflightBackgroundContext(preResolved)}`;
  } catch {
    return params.userText;
  }
}

const ENV_FAILURE_PATTERNS = [
  "compilation already running",
  "no sketch open",
  "no target board selected",
  "compilation cancelled",
  "cancelled",
  "aborted",
  "arduino-cli not found",
];

export function isEnvironmentCompileFailure(stderr: string, error?: string): boolean {
  const combined = `${stderr}\n${error || ""}`.trim().toLowerCase();
  if (!combined) return false;
  return ENV_FAILURE_PATTERNS.some((pat) => combined.includes(pat));
}

export function extractCompilerErrorSnippet(
  stderr: string,
  error?: string,
  stdout?: string
): string {
  const raw = [stderr, error, stdout]
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .join("\n")
    .trim();

  if (!raw) return "Unknown compiler error.";

  const lines = raw.split(/\r?\n/);
  const selectedIndices = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (
      /\b(?:fatal error|error|undefined reference|multiple definition|was not declared|no matching function|expected)\b/i.test(
        line
      )
    ) {
      for (let ctx = Math.max(0, i - 1); ctx <= Math.min(lines.length - 1, i + 1); ctx++) {
        const ctxLine = lines[ctx] ?? "";
        if (!/^Multiple libraries were found/i.test(ctxLine.trim())) {
          selectedIndices.add(ctx);
        }
      }
    }
  }

  const focused =
    selectedIndices.size > 0
      ? [...selectedIndices]
          .sort((a, b) => a - b)
          .map((idx) => lines[idx] ?? "")
          .join("\n")
      : raw;

  return focused.length > 1800 ? `${focused.slice(0, 1800)}\n...(truncated)` : focused;
}

export interface MissingCoreSkipDecision {
  kind: "air-gapped" | "already-active" | "already-paused" | "start-download";
  platformId: string;
  actionLabel: string;
  noticeText: string;
}

/** Decides whether agent auto-verify should skip compiling and trigger/report a missing board core download. */
export function decideMissingCoreAction(params: {
  targetFqbn: string;
  status: {
    arduinoCliAvailable: boolean;
    installedCores: readonly string[];
    airGappedMode: boolean;
  } | null;
  downloads: readonly { kind: string; target: string; status: string }[];
  shouldFlash?: boolean | undefined;
}): MissingCoreSkipDecision | null {
  const platformId = extractPlatformId(params.targetFqbn);
  if (!platformId || !params.status || !params.status.arduinoCliAvailable) return null;
  if (params.status.installedCores.includes(platformId)) return null;

  const flashNote = params.shouldFlash ? " Upload was also skipped." : "";
  if (params.status.airGappedMode) {
    return {
      kind: "air-gapped",
      platformId,
      actionLabel: `Skipped verify — ${platformId} unavailable offline`,
      noticeText: `Board core \`${platformId}\` isn't installed and Air-Gapped Mode blocks downloading it. Skipped auto-verify.${flashNote}`,
    };
  }

  const existing = params.downloads.find((d) => d.kind === "core" && d.target === platformId);
  if (existing?.status === "downloading" || existing?.status === "queued") {
    return {
      kind: "already-active",
      platformId,
      actionLabel: `Skipped verify — downloading ${platformId}`,
      noticeText: `Board core \`${platformId}\` is still downloading in Downloads Manager. Skipped auto-verify; click Verify once it finishes.${flashNote}`,
    };
  }
  if (existing?.status === "paused") {
    return {
      kind: "already-paused",
      platformId,
      actionLabel: `Skipped verify — ${platformId} paused`,
      noticeText: `Board core \`${platformId}\` is paused in Downloads Manager. Skipped auto-verify; resume it there, then click Verify.${flashNote}`,
    };
  }
  return {
    kind: "start-download",
    platformId,
    actionLabel: `Skipped verify — downloading ${platformId}`,
    noticeText: `Board core \`${platformId}\` isn't installed yet — started downloading it in Downloads Manager. Skipped auto-verify; click Verify once it finishes.${flashNote}`,
  };
}

export function buildAutoHealPrompt(
  originalRequest: string,
  compilerError: string,
  attempt: number,
  maxAttempts: number = MAX_AUTO_HEAL_ATTEMPTS
): string {
  return [
    `Compiler verification failed (auto-repair pass ${attempt}/${maxAttempts}).`,
    `Original user goal: ${originalRequest}`,
    `Compiler diagnostics:\n\`\`\`text\n${compilerError}\n\`\`\``,
    `Fix EVERY compiler error cleanly while preserving the intended functionality. Output the COMPLETE fixed, compilable sketch inside <flash_action type="edit_code">...</flash_action> tags first, followed by a 1-sentence note of what you fixed.`,
  ].join("\n\n");
}
