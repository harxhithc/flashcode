#!/usr/bin/env node
/**
 * Rust allow-attribute ratchet guard.
 * Fails if bare #[allow(dead_code|unused_imports)] attributes exist in src-tauri/src/.
 * Conditional #[cfg_attr(not(feature = "proprietary"), allow(...))] attributes are permitted.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const MAX_ALLOWED = 0;

function parseArgs(argv) {
  const args = { root: defaultRoot, max: MAX_ALLOWED };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--max") args.max = Number.parseInt(argv[++i] ?? "0", 10);
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-rust-allow-ratchet.mjs [--root <dir>] [--max <n>]");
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

function walkRsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkRsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith(".rs")) out.push(full);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const scanDir = path.join(args.root, "src-tauri", "src");
  const files = walkRsFiles(scanDir).sort();
  const findings = [];
  let cfgAttrCount = 0;

  for (const full of files) {
    const rel = toPosix(path.relative(args.root, full));
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.startsWith("//")) continue;
      if (/#\[cfg_attr\([^)]*allow\((?:[^)]*\b(?:dead_code|unused_imports)\b)/.test(line)) {
        cfgAttrCount++;
        continue;
      }
      if (/#!?\[allow\((?:[^)]*\b(?:dead_code|unused_imports)\b)/.test(line)) {
        findings.push(`${rel}:${i + 1}: ${line}`);
      }
    }
  }

  if (findings.length > args.max) {
    console.error(
      `Rust allow ratchet failed: ${findings.length} bare #[allow(dead_code|unused_imports)] ` +
        `found (max ${args.max}):`,
    );
    for (const item of findings) console.error(`  - ${item}`);
    process.exit(1);
  }

  console.log(
    `Rust allow ratchet passed: ${findings.length} bare #[allow(dead_code|unused_imports)] ` +
      `(max ${args.max}), ${cfgAttrCount} cfg_attr allowance(s) across ${files.length} Rust files.`,
  );
}

main();
