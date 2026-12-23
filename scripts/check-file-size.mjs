#!/usr/bin/env node
/**
 * File-size guard.
 *   warn mode (default): report files over 500 lines and exit 0.
 *   enforce mode: fail on files over 600 lines unless allowlisted, and always fail over 1000.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const SOURCE_EXTENSIONS = new Set([".rs", ".ts", ".tsx", ".mjs", ".js", ".jsx", ".cjs"]);
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "build", "out"]);
const SCOPE_DIRS = ["src", "src-tauri/src", "src-tauri/tests", "scripts"];

function parseArgs(argv) {
  const args = { mode: "warn", root: defaultRoot, baseline: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode") args.mode = argv[++i] ?? "";
    else if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--baseline") args.baseline = path.resolve(argv[++i] ?? "");
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-file-size.mjs [--mode warn|enforce] [--root <dir>] [--baseline <file>]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  if (!["warn", "enforce"].includes(args.mode)) {
    console.error(`Invalid --mode "${args.mode}" (expected "warn" or "enforce")`);
    process.exit(1);
  }
  return args;
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function countLines(text) {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  if (text.length > 0 && !text.endsWith("\n")) count++;
  return count;
}

function walkSourceFiles(dir, out) {
  if (!fs.existsSync(dir)) return;
  const stat = fs.statSync(dir);
  if (stat.isFile()) {
    if (SOURCE_EXTENSIONS.has(path.extname(dir))) out.push(dir);
    return;
  }
  if (!stat.isDirectory()) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkSourceFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(path.join(dir, entry.name));
    }
  }
}

function loadJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function allowlistSet(baseline) {
  const entries = Array.isArray(baseline?.sizeAllowlist) ? baseline.sizeAllowlist : [];
  return new Set(
    entries
      .map((entry) => (typeof entry === "string" ? entry : entry?.path))
      .filter((value) => typeof value === "string")
      .map((value) => value.replace(/\\/g, "/")),
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.root;
  const baselinePath = args.baseline ?? path.join(root, "scripts", "architecture-baseline.json");
  const baseline = loadJson(baselinePath);
  const allowlist = allowlistSet(baseline);

  const scopedDirs = SCOPE_DIRS.map((dir) => path.join(root, ...dir.split("/"))).filter(
    (dir) => fs.existsSync(dir) && fs.statSync(dir).isDirectory(),
  );
  const scanRoots = scopedDirs.length > 0 ? scopedDirs : [root];
  const files = [];
  for (const dir of scanRoots) walkSourceFiles(dir, files);

  const sizes = files
    .map((full) => {
      const rel = toPosix(path.relative(root, full));
      return { path: rel, loc: countLines(fs.readFileSync(full, "utf8")) };
    })
    .sort((a, b) => b.loc - a.loc || a.path.localeCompare(b.path));
  const over500 = sizes.filter((file) => file.loc > 500);
  const over600Count = sizes.filter((file) => file.loc > 600).length;
  const over1000Count = sizes.filter((file) => file.loc > 1000).length;

  console.log(
    `File size report (${args.mode} mode): scanned ${sizes.length} files; ` +
      `${over500.length} over 500, ${over600Count} over 600, ${over1000Count} over 1000.`,
  );
  for (const file of over500) {
    let status = "WARN >500";
    if (file.loc > 1000) status = args.mode === "enforce" ? "HARD >1000" : "WARN >1000";
    else if (file.loc > 600) {
      if (allowlist.has(file.path)) status = "ALLOWLISTED >600";
      else status = args.mode === "enforce" ? "FAIL >600" : "WARN >600";
    } else if (allowlist.has(file.path)) status = "ALLOWLISTED";
    console.log(`  ${String(file.loc).padStart(5)}  ${status.padEnd(18)} ${file.path}`);
  }

  if (baseline && Array.isArray(baseline.sizeLedger)) {
    const actual = new Map(sizes.map((file) => [file.path, file.loc]));
    let missing = 0;
    let drifted = 0;
    for (const entry of baseline.sizeLedger) {
      const loc = actual.get(entry.path);
      if (loc === undefined) missing++;
      else if (loc !== entry.loc) drifted++;
    }
    console.log(
      `Baseline ledger: ${baseline.sizeLedger.length} entries, ` +
        `${baseline.sizeLedger.length - missing} present, ${missing} missing, ${drifted} size drift.`,
    );
  }

  if (args.mode === "enforce") {
    const violations = [];
    for (const file of sizes) {
      if (file.loc > 1000) {
        violations.push(`${file.path} has ${file.loc} lines (hard limit 1000)`);
      } else if (file.loc > 600 && !allowlist.has(file.path)) {
        violations.push(`${file.path} has ${file.loc} lines (limit 600, not allowlisted)`);
      }
    }
    if (violations.length > 0) {
      console.error(`File size guard failed (${violations.length} violation(s)):`);
      for (const violation of violations) console.error(`  - ${violation}`);
      process.exit(1);
    }
    console.log("File size guard passed (enforce mode).");
  }
}

main();
