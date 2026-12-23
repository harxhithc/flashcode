// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { computeDiagnosticsHash, fnv1aHex } from "./hashing.ts";

export interface DiagnosticInput {
  severity?: string;
  file?: string;
  line?: number;
  message?: string;
}

export interface EvalCallbacks {
  addEvidence: (key: string, fact: string) => void;
  setEvidence: (key: string, fact: string) => void;
  recordFileChanged: (path: string) => number;
  applyCompile: (
    computed: { hash: string; lines: string[] },
    compileOk: boolean,
    diagLabel: string
  ) => { changedCompileState: boolean; unchangedDiagnostic: boolean };
}

function addLibraryEvidence(add: EvalCallbacks["addEvidence"], name: string, ver: string): void {
  if (!name) return;
  add(`lib:${name}${ver ? `@${ver}` : ""}`, ver ? `${name}@${ver}` : name);
}

export function addReplacements(add: EvalCallbacks["addEvidence"], lib: string, repls: unknown[]): void {
  for (const rep of repls) {
    if (!rep || typeof rep !== "object") continue;
    const rec = rep as Record<string, unknown>;
    const fromSym = typeof rec.removedSymbol === "string" ? rec.removedSymbol : "";
    const toSym = typeof rec.replacement === "string" ? rec.replacement : "";
    if (fromSym && toSym) {
      add(`migration:${lib}:${fromSym}->${toSym}`, `${fromSym} -> ${toSym}`);
    }
  }
}

export function evaluateToolOutput(
  toolName: string,
  args: Record<string, unknown>,
  out: Record<string, unknown>,
  cb: EvalCallbacks
): {
  changedFile: string | undefined;
  changedCompileState: boolean;
  diagnosticHash: string | undefined;
  unchangedDiagnostic: boolean;
} {
  let changedFile: string | undefined;
  let changedCompileState = false;
  let diagnosticHash: string | undefined;
  let unchangedDiagnostic = false;

  const runCompile = (
    diags: DiagnosticInput[],
    stderr: string | undefined,
    ok: boolean,
    okLabel: string,
    failLabel: string
  ) => {
    const computed = computeDiagnosticsHash(diags, stderr, ok);
    diagnosticHash = computed.hash;
    const applied = cb.applyCompile(computed, ok, ok ? okLabel : failLabel);
    if (applied.changedCompileState) changedCompileState = true;
    unchangedDiagnostic = applied.unchangedDiagnostic;
  };

  switch (toolName) {
    case "read_file": {
      const path = typeof out.path === "string" ? out.path : String(args.path || "");
      const hasContent = typeof out.content === "string";
      if (path && (hasContent || out.totalLines === 0)) {
        const start =
          typeof out.startLine === "number"
            ? out.startLine
            : typeof args.start_line === "number"
              ? args.start_line
              : undefined;
        const end =
          typeof out.endLine === "number"
            ? out.endLine
            : typeof args.end_line === "number"
              ? args.end_line
              : undefined;
        const suffix =
          start !== undefined || end !== undefined ? `@${start ?? 1}-${end ?? "?"}` : "";
        cb.addEvidence(
          `file:${path}${suffix}`,
          suffix ? `read ${path} (lines ${start ?? 1}-${end ?? "?"})` : `read ${path}`
        );
      }
      break;
    }

    case "list_workspace_files": {
      const files = Array.isArray(out.files)
        ? out.files.filter((f): f is string => typeof f === "string")
        : [];
      if (files.length > 0) {
        cb.addEvidence(
          `workspace:files:${files.length}`,
          `workspace has ${files.length} file(s): ${files.slice(0, 4).join(", ")}`
        );
        for (const f of files.slice(0, 20)) {
          cb.addEvidence(`file:${f}`, `workspace file ${f}`);
        }
      }
      break;
    }

    case "find_files": {
      for (const item of Array.isArray(out.files) ? out.files : []) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const path = typeof rec.path === "string" ? rec.path : "";
        const lib = typeof rec.library === "string" ? rec.library : "";
        const ver = typeof rec.libraryVersion === "string" ? rec.libraryVersion : "";
        if (path) cb.addEvidence(`file:${path}`, `found file ${path}`);
        addLibraryEvidence(cb.addEvidence, lib, ver);
      }
      break;
    }

    case "search_workspace":
    case "find_symbol": {
      const matches = Array.isArray(out.matches) ? out.matches : [];
      const symbol =
        toolName === "find_symbol"
          ? typeof out.symbol === "string"
            ? out.symbol
            : String(args.symbol || "")
          : "";
      if (toolName === "find_symbol" && (matches.length === 0 || !symbol)) break;
      if (symbol) cb.addEvidence(`symbol:${symbol}`, `symbol ${symbol}`);
      for (const item of matches) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const file = typeof rec.file === "string" ? rec.file : "";
        const line = typeof rec.line === "number" ? rec.line : undefined;
        const lib = typeof rec.library === "string" ? rec.library : "";
        const ver = typeof rec.libraryVersion === "string" ? rec.libraryVersion : "";
        if (file) {
          const loc = line !== undefined ? `${file}@${line}` : file;
          cb.addEvidence(`file:${loc}`, symbol ? `${symbol} at ${loc}` : `match in ${loc}`);
        }
        addLibraryEvidence(cb.addEvidence, lib, ver);
      }
      break;
    }

    case "list_libraries": {
      for (const item of Array.isArray(out.libraries) ? out.libraries : []) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        addLibraryEvidence(
          cb.addEvidence,
          typeof rec.name === "string" ? rec.name : "",
          typeof rec.version === "string" ? rec.version : ""
        );
      }
      break;
    }

    case "library_info": {
      const name = typeof out.name === "string" ? out.name : String(args.name || "");
      const ver = typeof out.version === "string" ? out.version : "";
      if (name) {
        addLibraryEvidence(cb.addEvidence, name, ver);
        cb.addEvidence(
          `lib_info:${name}${ver ? `@${ver}` : ""}`,
          `inspected headers/examples for ${name}${ver ? `@${ver}` : ""}`
        );
      }
      break;
    }

    case "read_library_header": {
      const lib = typeof out.library === "string" ? out.library : String(args.library || "");
      const ver = typeof out.libraryVersion === "string" ? out.libraryVersion : "";
      const path = typeof out.path === "string" ? out.path : String(args.path || "main");
      const start = typeof out.startLine === "number" ? out.startLine : 1;
      const end = typeof out.endLine === "number" ? out.endLine : "?";
      if (lib) {
        addLibraryEvidence(cb.addEvidence, lib, ver);
        cb.addEvidence(`lib_header:${lib}:${path}@${start}-${end}`, `read ${lib}/${path} (${start}-${end})`);
      }
      break;
    }

    case "library_api": {
      const lib = typeof out.library === "string" ? out.library : String(args.library || "");
      const ver = typeof out.version === "string" ? out.version : "";
      const methods = Array.isArray(out.methods) ? out.methods : [];
      const depTypes = Array.isArray(out.dependentTypes) ? out.dependentTypes : [];
      const replacements = Array.isArray(out.replacements) ? out.replacements : [];
      const apiChanges = Array.isArray(out.apiChanges) ? out.apiChanges : [];
      if (lib && (methods.length > 0 || depTypes.length > 0 || replacements.length > 0 || apiChanges.length > 0)) {
        addLibraryEvidence(cb.addEvidence, lib, ver);
        if (methods.length > 0 || depTypes.length > 0) {
          cb.addEvidence(
            `lib_api:${lib}:${String(args.class_name || "*")}:${String(args.symbol || "*")}`,
            `inspected ${methods.length} API signature(s) in ${lib}`
          );
        }
        for (const dt of depTypes) {
          const dtName = dt && typeof dt === "object" ? (dt as Record<string, unknown>).name : undefined;
          if (typeof dtName === "string" && dtName) cb.addEvidence(`type:${dtName}`, `type ${dtName}`);
        }
        addReplacements(cb.addEvidence, lib, replacements);
      }
      break;
    }

    case "library_examples": {
      const lib = typeof out.library === "string" ? out.library : String(args.library || "");
      const matches = Array.isArray(out.matches) ? out.matches : [];
      if (lib && matches.length > 0) {
        for (const item of matches) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const file = typeof rec.file === "string" ? rec.file : "";
          const start = typeof rec.startLine === "number" ? rec.startLine : 1;
          if (file) cb.addEvidence(`lib_example:${lib}:${file}@${start}`, `example ${lib}/${file}:${start}`);
        }
      }
      break;
    }

    case "library_migration": {
      const lib = typeof out.library === "string" ? out.library : String(args.library || "");
      const ver = typeof out.installedVersion === "string" ? out.installedVersion : "";
      const replacements = Array.isArray(out.replacements) ? out.replacements : [];
      const apiChanges = Array.isArray(out.apiChanges) ? out.apiChanges : [];
      const releaseNotes = Array.isArray(out.releaseNotes) ? out.releaseNotes : [];
      if (lib && (replacements.length > 0 || apiChanges.length > 0 || releaseNotes.length > 0)) {
        addLibraryEvidence(cb.addEvidence, lib, ver);
        addReplacements(cb.addEvidence, lib, replacements);
        if (apiChanges.length > 0 || releaseNotes.length > 0) {
          cb.addEvidence(`migration_notes:${lib}:${String(args.symbol || "all")}`, `migration info for ${lib}`);
        }
      }
      break;
    }

    case "apply_patch":
    case "propose_file_edit": {
      const path = typeof out.path === "string" ? out.path : String(args.path || "");
      const isDryRun = out.dryRun === true;
      const isNoOp = out.noOp === true || out.changed === false;
      if (!isDryRun && !isNoOp && (out.applied === true || out.staged === true || Boolean(path)) && path) {
        changedFile = path;
        const version = cb.recordFileChanged(path);
        cb.setEvidence(`edit:${path}:v${version}`, `${out.applied ? "patched" : "staged"} ${path}`);
      }
      const verif = out.verification && typeof out.verification === "object"
        ? (out.verification as Record<string, unknown>)
        : null;
      if (verif && verif.compiled === true) {
        runCompile(
          Array.isArray(verif.diagnostics) ? (verif.diagnostics as DiagnosticInput[]) : [],
          undefined,
          verif.success === true,
          "compile passed",
          "compile failed"
        );
      }
      break;
    }

    case "compile_active_sketch":
      runCompile([], typeof out.stderr === "string" ? out.stderr : "", out.success === true, "compile passed", "compile failed");
      break;

    case "get_compile_diagnostics": {
      const diags = Array.isArray(out.diagnostics) ? (out.diagnostics as DiagnosticInput[]) : [];
      runCompile(diags, undefined, out.success === true && diags.length === 0, "no compiler errors", "compiler diagnostic found");
      break;
    }

    case "search_and_install_library": {
      const installed = out.status === "installed" || out.success === true;
      const libName = typeof out.libraryName === "string" ? out.libraryName : String(args.library_name || "");
      if (installed && libName) cb.addEvidence(`lib_installed:${libName}`, `installed ${libName}`);
      break;
    }

    case "read_serial_snapshot": {
      const lines = Array.isArray(out.lines) ? out.lines.filter((l): l is string => typeof l === "string") : [];
      if (lines.length > 0) cb.addEvidence(`serial:${fnv1aHex(lines.join("\n"))}`, `read ${lines.length} serial line(s)`);
      break;
    }

    case "query_attachment_chunks": {
      const excerpts = Array.isArray(out.excerpts) ? out.excerpts : [];
      const count = typeof out.count === "number" ? out.count : excerpts.length;
      if (count > 0) {
        cb.addEvidence(
          `attachment:${fnv1aHex(JSON.stringify(excerpts).slice(0, 1200))}`,
          `found ${count} datasheet excerpt(s)`
        );
      }
      break;
    }

    default:
      break;
  }

  return { changedFile, changedCompileState, diagnosticHash, unchangedDiagnostic };
}
