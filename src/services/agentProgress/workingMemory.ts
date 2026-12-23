// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai/types.ts";
import { groupTranscriptTurns, isCompactedToolContent } from "../agent/transcript.ts";
import { computeDiagnosticsHash, extractStderrDiagnostics } from "./hashing.ts";
import { addReplacements } from "./trackerEval.ts";

function buildWorkingMemoryDigest(messages: AgentToolMessage[]): string {
  const inspectedFiles = new Set<string>();
  const modifiedFiles = new Set<string>();
  const apiHints = new Set<string>();
  const failedLookups = new Set<string>();
  let latestDiags: string[] = [];

  const callById = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (const m of messages) {
    if (m.role !== "assistant" || !Array.isArray(m.toolCalls)) continue;
    for (const tc of m.toolCalls) {
      if (tc.id) {
        callById.set(tc.id, { name: tc.name, args: tc.arguments || {} });
      }
    }
  }

  for (const m of messages) {
    if (m.role !== "tool" || !m.content) continue;
    let parsed: Record<string, unknown> | null = null;
    try {
      const candidate = JSON.parse(m.content) as Record<string, unknown>;
      parsed = candidate && typeof candidate === "object" ? candidate : null;
    } catch {
      parsed = null;
    }
    const call = m.toolCallId ? callById.get(m.toolCallId) : undefined;
    const toolName = m.toolName || call?.name || "";
    const data =
      parsed && typeof parsed.data === "object" && parsed.data !== null
        ? (parsed.data as Record<string, unknown>)
        : parsed;
    const compacted = isCompactedToolContent(m.content);
    const ok = parsed?.ok !== false && !compacted;

    if (!parsed || compacted) {
      if (compacted && typeof parsed?.target === "string") {
        inspectedFiles.add(parsed.target);
      }
      continue;
    }

    if (!ok) {
      const errText =
        typeof parsed.error === "string"
          ? parsed.error
          : typeof parsed.summary === "string"
            ? parsed.summary
            : "";
      if (toolName && errText && !errText.includes("Duplicate tool call skipped")) {
        const target =
          typeof call?.args?.path === "string"
            ? call.args.path
            : typeof call?.args?.symbol === "string"
              ? call.args.symbol
              : "";
        failedLookups.add(
          `${toolName}${target ? `(${target})` : ""}: ${errText.slice(0, 90)}`
        );
      }
      continue;
    }

    if (!data) continue;
    if (toolName === "read_file" || toolName === "read_library_header") {
      const p =
        typeof data.path === "string"
          ? data.path
          : typeof call?.args?.path === "string"
            ? call.args.path
            : "";
      if (p) inspectedFiles.add(p);
    } else if (toolName === "apply_patch" || toolName === "propose_file_edit") {
      const p =
        typeof data.path === "string"
          ? data.path
          : typeof call?.args?.path === "string"
            ? call.args.path
            : "";
      const summary = typeof data.summary === "string" ? data.summary : "";
      if (p) modifiedFiles.add(summary ? `${p} (${summary})` : p);
    } else if (toolName === "library_api") {
      const methods = Array.isArray(data.methods) ? data.methods : [];
      for (const meth of methods.slice(0, 4)) {
        if (meth && typeof meth === "object") {
          const sig = (meth as Record<string, unknown>).signature;
          if (typeof sig === "string" && sig.trim()) apiHints.add(sig.trim());
        }
      }
      const deps = Array.isArray(data.dependentTypes) ? data.dependentTypes : [];
      for (const dep of deps.slice(0, 3)) {
        if (dep && typeof dep === "object") {
          const name = (dep as Record<string, unknown>).name;
          if (typeof name === "string" && name.trim()) apiHints.add(`type ${name.trim()}`);
        }
      }
      const repls = Array.isArray(data.replacements) ? data.replacements : [];
      addReplacements((_k, fact) => apiHints.add(fact), "", repls.slice(0, 4));
    } else if (toolName === "library_migration") {
      const repls = Array.isArray(data.replacements) ? data.replacements : [];
      addReplacements((_k, fact) => apiHints.add(fact), "", repls.slice(0, 4));
    } else if (toolName === "compile_active_sketch") {
      if (data.success === true) {
        latestDiags = [];
      } else if (typeof data.stderr === "string" && data.stderr.trim()) {
        latestDiags = extractStderrDiagnostics(data.stderr);
      }
    } else if (toolName === "get_compile_diagnostics") {
      const diags = Array.isArray(data.diagnostics) ? data.diagnostics : [];
      if (data.success === true && diags.length === 0) {
        latestDiags = [];
      } else {
        latestDiags = computeDiagnosticsHash(
          diags as Array<{ severity?: string; file?: string; line?: number; message?: string }>,
          undefined,
          false
        ).lines;
      }
    }
  }

  const lines: string[] = [];
  if (inspectedFiles.size > 0) {
    lines.push(`- Inspected files: ${Array.from(inspectedFiles).slice(-8).join(", ")}`);
  }
  if (modifiedFiles.size > 0) {
    lines.push(`- Modified files: ${Array.from(modifiedFiles).slice(-6).join("; ")}`);
  }
  if (apiHints.size > 0) {
    lines.push(`- Resolved API / migration hints: ${Array.from(apiHints).slice(0, 6).join(" | ")}`);
  }
  if (latestDiags.length > 0) {
    lines.push(`- Latest diagnostics: ${latestDiags.slice(0, 3).join(" | ")}`);
  }
  if (failedLookups.size > 0) {
    lines.push(`- Avoid repeating failed calls: ${Array.from(failedLookups).slice(-4).join("; ")}`);
  }
  return lines.join("\n");
}

/**
 * Builds a compact Continue transcript from a previous run's summary,
 * deterministic WorkingMemory digest, and most recent atomic message groups
 * (never splitting assistant toolCalls from tool results).
 */
export function buildContinueContext(params: {
  historyMessages: AgentToolMessage[];
  resumeSummary?: string | undefined;
  maxTailGroups?: number | undefined;
}): AgentToolMessage[] {
  const maxTailGroups = Math.max(1, params.maxTailGroups ?? 2);
  const raw = params.historyMessages.filter((m) => m && m.role !== "system");

  let latestPinnedRepair: AgentToolMessage | undefined;
  for (let i = raw.length - 1; i >= 0; i--) {
    const m = raw[i];
    if (m?.role === "user" && m.content?.startsWith("[PINNED_REPAIR_CONTEXT]")) {
      latestPinnedRepair = { ...m };
      break;
    }
  }

  const workingMemory = buildWorkingMemoryDigest(raw);

  const groups = groupTranscriptTurns(raw, { clone: true, skipPinnedRepair: true });

  const tailGroups = groups.slice(-maxTailGroups);
  const tailMessages = tailGroups.flat().map((m) => {
    if (m.role === "tool" && m.content.length > 1200) {
      return {
        ...m,
        content: `${m.content.slice(0, 1180)}...[truncated]`,
      };
    }
    return m;
  });

  const result: AgentToolMessage[] = [];
  if (params.resumeSummary?.trim()) {
    result.push({
      role: "user",
      content: `[PREVIOUS_RUN_SUMMARY]\n${params.resumeSummary.trim()}`,
    });
  }
  if (workingMemory) {
    result.push({
      role: "user",
      content: `[WORKING_MEMORY]\n${workingMemory}`,
    });
  }
  if (latestPinnedRepair) {
    result.push(latestPinnedRepair);
  }
  result.push(...tailMessages);
  return result;
}
