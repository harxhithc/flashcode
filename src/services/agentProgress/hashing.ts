// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function normalizePathArg(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/")
    .toLowerCase();
}

export function normalizeScope(
  raw: unknown,
  fallback: "workspace" | "libraries" | "all"
): "workspace" | "libraries" | "all" {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "workspace" || s === "libraries" || s === "all") return s;
  return fallback;
}

export function tokenizeQuery(raw: string): string[] {
  const tokens = raw
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  return Array.from(new Set(tokens)).sort();
}

export function extractStderrDiagnostics(stderr: string): string[] {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const errorLines = lines.filter((l) => /\b(error|fatal error):/i.test(l));
  const chosen = errorLines.length > 0 ? errorLines : lines;
  return chosen.slice(0, 5);
}

function normalizeDiagnosticLineForHash(line: string): string {
  return line
    .trim()
    .replace(/\\/g, "/")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function computeDiagnosticsHash(
  diagnostics: Array<{ severity?: string; file?: string; line?: number; message?: string }>,
  stderr?: string,
  compileSucceeded?: boolean
): { hash: string; lines: string[] } {
  if (compileSucceeded === true && diagnostics.length === 0) {
    return { hash: "diag:clean", lines: [] };
  }

  if (diagnostics.length > 0) {
    const errors = diagnostics.filter((d) => {
      const sev = (d.severity || "").toLowerCase();
      return sev === "error" || sev === "fatal";
    });
    const source = errors.length > 0 ? errors : diagnostics;
    const lines = source.slice(0, 5).map((d) => {
      const loc = d.file
        ? `${d.file}${typeof d.line === "number" && d.line > 0 ? `:${d.line}` : ""}: `
        : "";
      const sev = d.severity ? `${d.severity}: ` : "";
      return `${loc}${sev}${String(d.message || "").trim()}`.trim();
    });
    const canonical = source
      .map(
        (d) =>
          `${(d.severity || "error").toLowerCase()}|${normalizePathArg(d.file)}|${d.line || 0}|${normalizeDiagnosticLineForHash(String(d.message || ""))}`
      )
      .join("\n");
    return { hash: `diag:${fnv1aHex(canonical)}`, lines };
  }

  const lines = stderr ? extractStderrDiagnostics(stderr) : [];
  if (lines.length === 0) {
    return {
      hash: compileSucceeded ? "diag:clean" : "diag:unknown",
      lines: [],
    };
  }
  const canonical = lines.map(normalizeDiagnosticLineForHash).join("\n");
  return { hash: `diag:${fnv1aHex(canonical)}`, lines };
}
