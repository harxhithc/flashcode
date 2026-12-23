// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Tool schemas advertised to live evaluation models. */
export const TOOL_DEFINITIONS = [
  {
    name: "read_file",
    description:
      "Read lines of a file in the active sketch workspace. Prefer start_line/end_line for large files.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path in the sketch workspace." },
        start_line: { type: "integer", description: "Optional 1-based start line." },
        end_line: { type: "integer", description: "Optional 1-based end line." },
      },
      required: ["path"],
    },
  },
  {
    name: "find_files",
    description: "Find files by name or glob pattern in the sketch workspace.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Filename or glob pattern, e.g. '*.h' or '*.cpp'." },
        limit: { type: "integer", description: "Maximum number of results (default 20)." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "find_symbol",
    description:
      "Search declarations and references of a C/C++ symbol across the sketch workspace.",
    parameters: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Symbol name, e.g. 'ConfigLoRa_t' or 'begin'." },
        limit: { type: "integer", description: "Maximum matches (default 30)." },
      },
      required: ["symbol"],
    },
  },
  {
    name: "apply_patch",
    description:
      "Apply targeted search/replace edits or SEARCH/REPLACE patch blocks to a sketch file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path in the sketch workspace." },
        edits: {
          type: "array",
          description: "List of { old_text, new_text } replacements applied in order.",
          items: {
            type: "object",
            properties: {
              old_text: { type: "string", description: "Exact existing text to replace." },
              new_text: { type: "string", description: "Replacement text." },
            },
            required: ["old_text", "new_text"],
          },
        },
        patch: {
          type: "string",
          description:
            "Optional <<<<<<< SEARCH\\n...\\n=======\\n...\\n>>>>>>> REPLACE patch block.",
        },
        summary: { type: "string", description: "Short summary of the change." },
        verify: {
          type: "boolean",
          description: "When true, run compile verification immediately after patching.",
        },
      },
      required: ["path", "summary"],
    },
  },
  {
    name: "compile_active_sketch",
    description: "Compile the active sketch with arduino-cli for the target board FQBN.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
];

export function checkArduinoCliAvailable() {
  try {
    execFileSync("arduino-cli", ["version"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export function resolveSafeWorkspacePath(workspaceDir, relPath) {
  const clean = String(relPath || "").trim();
  if (!clean) throw new Error("Path must be a non-empty relative path.");
  const abs = path.resolve(workspaceDir, clean);
  if (abs !== workspaceDir && !abs.startsWith(workspaceDir + path.sep)) {
    throw new Error(`Path escapes workspace: ${relPath}`);
  }
  return abs;
}

function listWorkspaceFiles(dir, rootDir = dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listWorkspaceFiles(full, rootDir));
    } else {
      results.push(path.relative(rootDir, full));
    }
  }
  return results.sort();
}

function globToRegex(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function parseSearchReplaceBlocks(patchText) {
  const blocks = [];
  const regex = /<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
  let match;
  while ((match = regex.exec(patchText)) !== null) {
    blocks.push({ old_text: match[1], new_text: match[2] });
  }
  return blocks;
}

export function runCompile(workspaceDir, fqbn, compileEnabled) {
  if (!compileEnabled) {
    return {
      success: true,
      skipped: true,
      note: "Compile skipped (--no-compile or arduino-cli unavailable).",
    };
  }
  try {
    const stdout = execFileSync(
      "arduino-cli",
      ["compile", "--fqbn", fqbn, workspaceDir],
      { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }
    );
    return { success: true, skipped: false, stdoutTail: stdout.slice(-800), stderr: "" };
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr) : String(err?.message || err);
    const stdout = err?.stdout ? String(err.stdout) : "";
    return { success: false, skipped: false, stdoutTail: stdout.slice(-400), stderr: stderr.slice(-1600) };
  }
}

export function executeLocalTool(toolName, args, ctx) {
  try {
    switch (toolName) {
      case "read_file": {
        const abs = resolveSafeWorkspacePath(ctx.workspaceDir, args.path);
        if (!fs.existsSync(abs)) {
          return { ok: false, error: `File not found: ${args.path}` };
        }
        const lines = fs.readFileSync(abs, "utf8").split("\n");
        const start = Math.max(1, Number(args.start_line) || 1);
        const end = Math.min(lines.length, Number(args.end_line) || Math.min(lines.length, start + 199));
        const numbered = lines
          .slice(start - 1, end)
          .map((line, idx) => `${start + idx}: ${line}`)
          .join("\n");
        return { ok: true, path: args.path, startLine: start, endLine: end, content: numbered };
      }

      case "find_files": {
        const allFiles = listWorkspaceFiles(ctx.workspaceDir);
        const pattern = String(args.pattern || "*").trim();
        const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
        const rx = globToRegex(pattern);
        const matched = allFiles.filter(
          (rel) => rx.test(rel) || rx.test(path.basename(rel)) || rel.includes(pattern)
        );
        return { ok: true, files: matched.slice(0, limit) };
      }

      case "find_symbol": {
        const symbol = String(args.symbol || "").trim();
        if (!symbol) return { ok: false, error: "symbol is required" };
        const needle = symbol.includes("::") ? symbol.split("::").pop() : symbol;
        const limit = Math.max(1, Math.min(40, Number(args.limit) || 30));
        const matches = [];
        for (const rel of listWorkspaceFiles(ctx.workspaceDir)) {
          const lines = fs.readFileSync(path.join(ctx.workspaceDir, rel), "utf8").split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes(needle)) {
              matches.push({ file: rel, line: i + 1, snippet: lines[i].trim() });
              if (matches.length >= limit) break;
            }
          }
          if (matches.length >= limit) break;
        }
        return { ok: true, symbol, matches };
      }

      case "apply_patch": {
        const abs = resolveSafeWorkspacePath(ctx.workspaceDir, args.path);
        const edits = Array.isArray(args.edits)
          ? args.edits
          : typeof args.patch === "string"
            ? parseSearchReplaceBlocks(args.patch)
            : [];
        if (edits.length === 0) {
          return { ok: false, error: "apply_patch requires non-empty edits or SEARCH/REPLACE patch." };
        }
        let content = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
        let appliedCount = 0;
        for (const edit of edits) {
          const oldText = String(edit.old_text ?? "");
          const newText = String(edit.new_text ?? "");
          if (oldText === "" && !fs.existsSync(abs)) {
            content = newText;
            appliedCount++;
            continue;
          }
          const idx = content.indexOf(oldText);
          if (idx === -1) {
            return {
              ok: false,
              error: `old_text not found in ${args.path}: ${JSON.stringify(oldText.slice(0, 120))}`,
            };
          }
          if (content.indexOf(oldText, idx + oldText.length) !== -1) {
            return {
              ok: false,
              error: `old_text matched multiple locations in ${args.path}; include more context.`,
            };
          }
          content = content.slice(0, idx) + newText + content.slice(idx + oldText.length);
          appliedCount++;
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
        const result = {
          ok: true,
          applied: true,
          path: args.path,
          hunksApplied: appliedCount,
          summary: String(args.summary || "Applied patch"),
        };
        if (args.verify === true) {
          result.compile = runCompile(ctx.workspaceDir, ctx.fqbn, ctx.compileEnabled);
          ctx.lastCompile = result.compile;
        }
        return result;
      }

      case "compile_active_sketch": {
        const comp = runCompile(ctx.workspaceDir, ctx.fqbn, ctx.compileEnabled);
        ctx.lastCompile = comp;
        return comp;
      }

      default:
        return { ok: false, error: `Unknown tool: ${toolName}` };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
