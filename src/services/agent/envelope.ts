// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { ToolExecutionResult, ToolResultEnvelope } from "../ai.ts";
import { compactToolOutputForModel } from "./toolOutput.ts";

interface EnvelopeFormatResult {
  ok?: boolean;
  summary: string;
  next?: string | undefined;
}

const arrayLen = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const numOrArrayLen = (num: unknown, arr: unknown): number =>
  typeof num === "number" ? num : arrayLen(arr);
const strOr = (v: unknown, fallback: string): string => String(v || fallback);

const FAILURE_NEXT_HINTS: Record<string, string> = {
  apply_patch: "Inspect the target lines with read_file and retry apply_patch.",
  compile_active_sketch: "Call get_compile_diagnostics or patch the failing file.",
};

type EnvelopeFormatter = (output: Record<string, unknown>) => EnvelopeFormatResult;

const ENVELOPE_FORMATTERS: Record<string, EnvelopeFormatter> = {
  read_file: (output) => {
    const path = typeof output.path === "string" ? output.path : "file";
    const start = typeof output.startLine === "number" ? output.startLine : 1;
    const end = typeof output.endLine === "number" ? output.endLine : start;
    return {
      summary: `Read ${path} lines ${start}-${end}`,
      ...(output.truncated && typeof output.nextStartLine === "number"
        ? { next: `Read more with start_line=${output.nextStartLine} or apply your patch now.` }
        : {}),
    };
  },
  list_workspace_files: (output) => ({
    summary: `Listed ${arrayLen(output.files)} workspace file(s)`,
  }),
  search_workspace: (output) => {
    const count = arrayLen(output.matches);
    return {
      summary: `Found ${count} match(es) for '${strOr(output.query, "")}'`,
      ...(count === 0
        ? { next: "No matches found; try find_symbol, library_api, or widen scope to 'all'." }
        : {}),
    };
  },
  find_files: (output) => ({
    summary: `Found ${numOrArrayLen(output.count, output.files)} file(s)`,
  }),
  find_symbol: (output) => {
    const count = arrayLen(output.matches);
    return {
      summary: `Found ${count} match(es) for '${strOr(output.symbol, "")}'`,
      ...(count === 0
        ? { next: "No symbol match; try library_migration or library_api for the target library." }
        : {}),
    };
  },
  library_api: (output) => {
    const lib = strOr(output.library, "library");
    const mCount = arrayLen(output.methods);
    const dtCount = arrayLen(output.dependentTypes);
    const repCount = arrayLen(output.replacements);
    if (repCount > 0) {
      return {
        summary: `Extracted ${mCount} method(s), ${dtCount} dependent type(s), and ${repCount} migration replacement(s) from ${lib}`,
        next: "Use the replacement signature/symbol with apply_patch.",
      };
    }
    return {
      summary: `Extracted ${mCount} method(s) and ${dtCount} dependent type(s) from ${lib}`,
      ...(mCount > 0 ? { next: "Apply the matching signature with apply_patch." } : {}),
    };
  },
  library_examples: (output) => {
    const count = arrayLen(output.matches);
    return {
      summary: `Found ${count} example snippet(s) in ${strOr(output.library, "library")}`,
      ...(count === 0 ? { next: "Try a broader query or inspect headers with library_api." } : {}),
    };
  },
  library_migration: (output) => {
    const count = arrayLen(output.replacements);
    return {
      summary: `Found ${count} migration replacement(s) for ${strOr(output.library, "library")}`,
      ...(count > 0 ? { next: "Use the replacement symbol with apply_patch." } : {}),
    };
  },
  apply_patch: (output) => {
    const path = strOr(output.path, "file");
    const verif =
      output.verification && typeof output.verification === "object"
        ? (output.verification as Record<string, unknown>)
        : null;
    if (output.dryRun === true) {
      return {
        summary: `Dry-run validated patch for ${path}`,
        next: "Re-run apply_patch without dry_run to commit changes.",
      };
    }
    if (output.noOp === true || output.changed === false) {
      return {
        summary: `No changes needed in ${path} (no-op patch)`,
        next: "Provide a different edit or run compile_active_sketch.",
      };
    }
    if (verif && verif.compiled === true) {
      const ok = verif.success === true;
      return {
        ok,
        summary: `Patched ${path} and verified compile (${ok ? "passed" : "failed"})`,
        next: ok
          ? "Compile verification passed; summarize the fix."
          : "Inspect verification diagnostics and patch the remaining error.",
      };
    }
    if (output.applied) {
      return {
        summary: `Patched ${path}`,
        next: "Run compile_active_sketch to verify the patch.",
      };
    }
    return {
      summary: `Staged patch for ${path}`,
      next: "Diff staged for user review.",
    };
  },
  propose_file_edit: (output) => {
    const path = strOr(output.path, "file");
    if (output.noOp === true || output.changed === false) {
      return { summary: `No changes needed in ${path} (no-op edit)` };
    }
    if (output.applied) {
      return {
        summary: `Updated ${path}`,
        next: "Run compile_active_sketch to verify the edit.",
      };
    }
    return {
      summary: `Staged edit for ${path}`,
      next: "Diff staged for user review.",
    };
  },
  compile_active_sketch: (output) => {
    const ok = output.success === true;
    return {
      ok,
      summary: ok ? "Compile succeeded with zero errors" : "Compile failed with diagnostics",
      next: ok
        ? "Build succeeded; summarize the verified result."
        : "Call get_compile_diagnostics for structured errors or patch the failing line.",
    };
  },
  set_target_board: (output) => {
    const switched = output.switched === true;
    if (switched) {
      return {
        ok: true,
        summary: `Switched target board to ${strOr(output.name, "board")} (${strOr(output.fqbn, "")})`,
        next: "Target board switched; run compile_active_sketch or apply_patch(verify: true) to verify.",
      };
    }
    return {
      ok: false,
      summary: `Target board '${strOr(output.requested, "board")}' is not installed or unavailable`,
      next: "Tell the user to install or select the requested board core; do not rewrite code for the wrong board.",
    };
  },
  get_compile_diagnostics: (output) => {
    const diags = Array.isArray(output.diagnostics) ? output.diagnostics : [];
    return {
      ok: output.success === true || diags.length > 0,
      summary:
        typeof output.summary === "string" && output.summary.trim()
          ? output.summary
          : `Parsed ${diags.length} structured diagnostic(s)`,
      ...(diags.length > 0
        ? { next: "Use library_api/library_migration if an API changed, or apply_patch directly." }
        : {}),
    };
  },
  search_and_install_library: (output) => {
    const status = strOr(output.status, "checked");
    return {
      ok: status !== "failed",
      summary: `Library '${strOr(output.libraryName, "library")}' status: ${status}`,
    };
  },
  read_serial_snapshot: (output) => ({
    summary: `Read ${arrayLen(output.lines)} serial monitor line(s)`,
  }),
  query_attachment_chunks: (output) => ({
    summary: `Retrieved ${numOrArrayLen(output.count, output.excerpts)} datasheet excerpt(s)`,
  }),
};

/**
 * Normalizes any tool execution outcome (success, compile failure, skip, timeout,
 * guardrail block) into the stable Phase 3 envelope: `{ ok, summary, data, next? }`.
 */
export function buildToolResultEnvelope(
  toolName: string,
  toolRes: ToolExecutionResult
): ToolResultEnvelope {
  if (!toolRes.success) {
    const errMsg = toolRes.error || "Tool execution failed.";
    const nextHint = FAILURE_NEXT_HINTS[toolName];
    return {
      ok: false,
      summary: errMsg,
      data: { error: errMsg },
      ...(nextHint ? { next: nextHint } : {}),
    };
  }

  const output = toolRes.output || {};
  const compactedData = compactToolOutputForModel(toolName, output);

  if (toolRes.envelope && typeof toolRes.envelope === "object") {
    return {
      ok: Boolean(toolRes.envelope.ok),
      summary: toolRes.envelope.summary || `Executed ${toolName}`,
      data: compactedData,
      ...(toolRes.envelope.next ? { next: toolRes.envelope.next } : {}),
    };
  }

  const formatter = ENVELOPE_FORMATTERS[toolName];
  if (!formatter) {
    return {
      ok: true,
      summary: `Executed ${toolName}`,
      data: compactedData,
    };
  }

  const formatted = formatter(output);
  return {
    ok: formatted.ok ?? true,
    summary: formatted.summary,
    data: compactedData,
    ...(formatted.next ? { next: formatted.next } : {}),
  };
}
