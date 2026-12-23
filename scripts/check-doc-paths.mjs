#!/usr/bin/env node
/**
 * Documentation & fixture path guard.
 * Verifies repo-relative source paths cited in key docs and HIL tests still exist.
 * Excludes LICENSE-PROPRIETARY by default until legal sign-off (pass --include-legal to check it).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const DEFAULT_DOCS = [
  "AGENTS.md",
  "COMPLIANCE.md",
  "CONTRIBUTING.md",
  "evals/agent/README.md",
];
const PATH_PREFIXES = "(?:src-tauri|src|scripts|evals|local|docs|\\.github)";
const BACKTICK_PATH_RE = new RegExp(
  "`(" + PATH_PREFIXES + "\\/[A-Za-z0-9_./-]+\\.(?:rs|ts|tsx|mjs|js|json|yml|yaml|md|css|html|toml|sh))`",
  "g",
);

function parseArgs(argv) {
  const args = { root: defaultRoot, includeLegal: false, mode: "enforce" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--include-legal") args.includeLegal = true;
    else if (arg === "--mode") args.mode = argv[++i] ?? "enforce";
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-doc-paths.mjs [--root <dir>] [--include-legal] [--mode enforce|warn]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return args;
}

function checkBacktickPaths(root, relFile, missing) {
  const full = path.join(root, ...relFile.split("/"));
  if (!fs.existsSync(full)) return;
  const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    BACKTICK_PATH_RE.lastIndex = 0;
    while ((m = BACKTICK_PATH_RE.exec(line)) !== null) {
      const candidate = m[1];
      if (candidate.includes("*") || candidate.includes("<") || candidate.includes("...")) continue;
      if (!fs.existsSync(path.join(root, ...candidate.split("/")))) {
        missing.push(`${relFile}:${i + 1}: missing path "${candidate}"`);
      }
    }
  }
}

function checkHilRelativePaths(root, missing) {
  const testsDir = path.join(root, "src-tauri", "tests");
  if (!fs.existsSync(testsDir)) return 0;
  let checked = 0;
  for (const entry of fs.readdirSync(testsDir)) {
    if (!/^hil_phase\d+\.rs$/.test(entry)) continue;
    checked++;
    const rel = `src-tauri/tests/${entry}`;
    const full = path.join(testsDir, entry);
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/["'](\.\.\/(?:local\/)?testing\/[A-Za-z0-9_./-]+)["']/);
      if (!m) continue;
      const target = path.resolve(path.join(root, "src-tauri"), m[1]);
      if (!fs.existsSync(target)) {
        missing.push(`${rel}:${i + 1}: missing relative fixture "${m[1]}"`);
      }
    }
  }
  return checked;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const docs = args.includeLegal ? [...DEFAULT_DOCS, "LICENSE-PROPRIETARY"] : DEFAULT_DOCS;
  const missing = [];

  for (const rel of docs) checkBacktickPaths(args.root, rel, missing);
  const hilCount = checkHilRelativePaths(args.root, missing);

  if (missing.length > 0) {
    const out = args.mode === "enforce" ? console.error : console.warn;
    out(`Doc path guard ${args.mode === "enforce" ? "failed" : "warnings"} (${missing.length} missing path(s)):`);
    for (const item of missing) out(`  - ${item}`);
    if (args.mode === "enforce") process.exit(1);
    return;
  }

  console.log(
    `Doc path guard passed: checked ${docs.length} doc file(s) and ${hilCount} HIL test file(s)` +
      (args.includeLegal ? " (incl. LICENSE-PROPRIETARY)." : " (LICENSE-PROPRIETARY deferred pending legal sign-off)."),
  );
}

main();
