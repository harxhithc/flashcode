// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { compactCompilerStderr } from "./budget.ts";

export function compactToolOutputForModel(
  toolName: string,
  output: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!output) return {};
  if (toolName === "propose_file_edit" || toolName === "apply_patch") {
    return {
      success: true,
      path: output.path,
      ...(output.isNewFile === true ? { isNewFile: true } : {}),
      applied: Boolean(output.applied),
      staged: Boolean(output.staged),
      ...(output.dryRun === true ? { dryRun: true } : {}),
      ...(output.noOp === true ? { noOp: true, changed: false } : {}),
      ...(typeof output.hunksApplied === "number" ? { hunksApplied: output.hunksApplied } : {}),
      ...(output.verification && typeof output.verification === "object"
        ? { verification: output.verification }
        : {}),
      summary: output.summary,
    };
  }
  if (toolName === "library_api") {
    const methods = Array.isArray(output.methods) ? output.methods.slice(0, 30) : [];
    const classes = Array.isArray(output.classes) ? output.classes.slice(0, 20) : [];
    const dependentTypes = Array.isArray(output.dependentTypes)
      ? output.dependentTypes.slice(0, 8)
      : [];
    const replacements = Array.isArray(output.replacements)
      ? output.replacements.slice(0, 6)
      : [];
    const apiChanges = Array.isArray(output.apiChanges)
      ? output.apiChanges.slice(0, 6)
      : [];
    const releaseNotes = Array.isArray(output.releaseNotes)
      ? output.releaseNotes.slice(0, 4)
      : [];
    return {
      library: output.library,
      version: output.version,
      classes,
      methods,
      dependentTypes,
      ...(replacements.length > 0 ? { replacements } : {}),
      ...(apiChanges.length > 0 ? { apiChanges } : {}),
      ...(releaseNotes.length > 0 ? { releaseNotes } : {}),
      ...(output.truncated ? { truncated: true } : {}),
    };
  }
  if (toolName === "library_examples") {
    const matches = Array.isArray(output.matches) ? output.matches.slice(0, 5) : [];
    const availableExamples = Array.isArray(output.availableExamples)
      ? output.availableExamples.slice(0, 12)
      : [];
    return {
      library: output.library,
      version: output.version,
      query: output.query,
      matches,
      count: output.count,
      ...(matches.length === 0 && availableExamples.length > 0
        ? { availableExamples }
        : {}),
    };
  }
  if (toolName === "library_migration") {
    return {
      library: output.library,
      installedVersion: output.installedVersion,
      ...(output.fromVersion ? { fromVersion: output.fromVersion } : {}),
      replacements: Array.isArray(output.replacements) ? output.replacements.slice(0, 6) : [],
      apiChanges: Array.isArray(output.apiChanges) ? output.apiChanges.slice(0, 6) : [],
      releaseNotes: Array.isArray(output.releaseNotes) ? output.releaseNotes.slice(0, 4) : [],
    };
  }
  if (toolName === "compile_active_sketch") {
    const rawStderr = typeof output.stderr === "string" ? output.stderr : "";
    const trimmedStderr = compactCompilerStderr(rawStderr, 2_400);
    // Rust serializes camelCase (`stdoutTail`, `memorySummary`); accept the legacy
    // snake_case shapes too so older mocks/tests keep working.
    const rawStdout =
      typeof output.stdoutTail === "string"
        ? output.stdoutTail
        : typeof output.stdout === "string"
          ? output.stdout
          : "";
    const memory =
      output.memorySummary && typeof output.memorySummary === "object"
        ? output.memorySummary
        : output.memory && typeof output.memory === "object"
          ? output.memory
          : undefined;
    return {
      success: Boolean(output.success),
      ...(trimmedStderr ? { stderr: trimmedStderr } : {}),
      ...(rawStdout ? { stdoutTail: rawStdout.slice(-600) } : {}),
      ...(memory ? { memorySummary: memory } : {}),
    };
  }
  if (toolName === "get_compile_diagnostics") {
    const rawDiags = Array.isArray(output.diagnostics) ? output.diagnostics : [];
    const seenDiags = new Set<string>();
    const seenNotes = new Set<string>();
    const seenSourceLines = new Set<string>();
    const dedupedDiags: Record<string, unknown>[] = [];

    for (const entry of rawDiags) {
      if (!entry || typeof entry !== "object") continue;
      const d = entry as Record<string, unknown>;
      const file = typeof d.file === "string" ? d.file : "";
      const line = typeof d.line === "number" ? d.line : 0;
      const severity = typeof d.severity === "string" ? d.severity : "error";
      const message = typeof d.message === "string" ? d.message : "";
      const key = `${severity}|${file}|${line}|${message.trim()}`;
      if (seenDiags.has(key)) continue;
      seenDiags.add(key);

      const rawContext = Array.isArray(d.contextLines) ? d.contextLines : [];
      const filteredContext = rawContext.filter((cl) => {
        if (!cl || typeof cl !== "object") return false;
        const clRec = cl as Record<string, unknown>;
        const ln = typeof clRec.line === "number" ? clRec.line : 0;
        if (!file || ln <= 0) return true;
        const srcKey = `${file}:${ln}`;
        if (seenSourceLines.has(srcKey)) return false;
        seenSourceLines.add(srcKey);
        return true;
      });

      const rawNotes = Array.isArray(d.notes) ? d.notes : [];
      const filteredNotes = rawNotes.filter((n): n is string => {
        if (typeof n !== "string" || !n.trim()) return false;
        const norm = n.trim();
        if (seenNotes.has(norm)) return false;
        seenNotes.add(norm);
        return true;
      });

      const cleanedDiag: Record<string, unknown> = {
        ...d,
        ...(filteredContext.length > 0 ? { contextLines: filteredContext } : {}),
        ...(filteredNotes.length > 0 ? { notes: filteredNotes } : {}),
      };
      if (filteredContext.length === 0) {
        delete cleanedDiag.contextLines;
      } else {
        // Avoid duplicating the same line in both `sourceLine` and `contextLines`
        delete cleanedDiag.sourceLine;
      }
      if (filteredNotes.length === 0) {
        delete cleanedDiag.notes;
      }
      dedupedDiags.push(cleanedDiag);
    }

    const rawChains = Array.isArray(output.includeChains) ? output.includeChains : [];
    const dedupedChains = Array.from(
      new Set(rawChains.filter((c): c is string => typeof c === "string" && c.trim().length > 0))
    ).slice(0, 5);

    return {
      ...output,
      diagnostics: dedupedDiags,
      ...(dedupedChains.length > 0 ? { includeChains: dedupedChains } : {}),
    };
  }
  return output;
}
