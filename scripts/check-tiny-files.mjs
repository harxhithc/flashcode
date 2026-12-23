#!/usr/bin/env node
/**
 * Tiny-file advisory guard (<=40 lines).
 * Flags very small production source files outside known roots/seams so
 * over-fragmented wrappers and single-function barrels get caught early.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const MAX_TINY = 40;
const PROD_EXT = new Set([".rs", ".ts", ".tsx"]);
const ALLOWLIST_BASENAMES = new Set(["mod.rs", "main.rs", "index.ts", "index.tsx", "types.ts"]);
const ALLOWLIST_PATHS = new Set([
  "src/services/themeHelpers.ts",
  "src/services/logger.ts",
  "src/services/edition.ts",
]);

function parseArgs(argv) {
  const args = { root: defaultRoot, mode: "warn", maxLines: MAX_TINY };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--mode") args.mode = argv[++i] ?? "warn";
    else if (arg === "--max-lines") args.maxLines = Number.parseInt(argv[++i] ?? "40", 10);
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-tiny-files.mjs [--root <dir>] [--mode warn|enforce] [--max-lines <n>]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return args;
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function countLines(text) {
  let count = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++;
  if (text.length > 0 && !text.endsWith("\n")) count++;
  return count;
}

function walkProd(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "tests" || entry.name === "node_modules") continue;
      walkProd(full, out);
    } else if (entry.isFile() && PROD_EXT.has(path.extname(entry.name))) {
      if (entry.name.endsWith("_tests.rs") || entry.name === "tests.rs") continue;
      out.push(full);
    }
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = [
    ...walkProd(path.join(args.root, "src")),
    ...walkProd(path.join(args.root, "src-tauri", "src")),
  ];
  const tiny = [];

  for (const full of files) {
    const rel = toPosix(path.relative(args.root, full));
    const base = path.basename(rel);
    if (ALLOWLIST_BASENAMES.has(base) || ALLOWLIST_PATHS.has(rel)) continue;
    const loc = countLines(fs.readFileSync(full, "utf8"));
    if (loc <= args.maxLines) tiny.push({ rel, loc });
  }
  tiny.sort((a, b) => a.loc - b.loc || a.rel.localeCompare(b.rel));

  console.log(
    `Tiny-file report (${args.mode} mode): ${tiny.length} production file(s) <=${args.maxLines} lines ` +
      `(scanned ${files.length} files).`,
  );
  for (const item of tiny) console.log(`  ${String(item.loc).padStart(3)}L  ${item.rel}`);

  if (args.mode === "enforce" && tiny.length > 0) {
    process.exit(1);
  }
}

main();
