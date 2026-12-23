#!/usr/bin/env node
/**
 * SPDX boundary guard.
 * Every file in scripts/proprietary-files.json must exist and keep its proprietary
 * SPDX header; no source file outside that manifest may contain the proprietary marker.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const SOURCE_EXTENSIONS = new Set([".rs", ".ts", ".tsx", ".mjs", ".js", ".jsx", ".cjs"]);
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", "build", "out", "gen", "binaries", "resources"]);
const DEFAULT_LICENSE = ["LicenseRef", "FlashCode", "Proprietary"].join("-");

function parseArgs(argv) {
  const args = { root: defaultRoot, manifest: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--manifest") args.manifest = path.resolve(argv[++i] ?? "");
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-spdx.mjs [--root <dir>] [--manifest <file>]");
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

function fromPosix(root, rel) {
  return path.join(root, ...rel.replace(/\\/g, "/").split("/"));
}

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkSourceFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.root;
  const manifestPath = args.manifest ?? path.join(root, "scripts", "proprietary-files.json");
  const violations = [];

  if (!fs.existsSync(manifestPath)) {
    console.error(`Missing proprietary manifest: ${manifestPath}`);
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const defaultHeader = manifest.license ?? DEFAULT_LICENSE;
  const entries = Array.isArray(manifest.files) ? manifest.files : [];
  const manifestPaths = new Set();
  const manifestHeaders = new Map();
  for (const entry of entries) {
    const rel = typeof entry === "string" ? entry : entry?.path;
    if (typeof rel !== "string" || rel.trim() === "") {
      violations.push("manifest contains an entry without a valid path");
      continue;
    }
    const normalized = toPosix(rel.replace(/\\/g, "/")).replace(/^\.\//, "");
    if (manifestPaths.has(normalized)) {
      violations.push(`duplicate manifest path: ${normalized}`);
      continue;
    }
    manifestPaths.add(normalized);
    manifestHeaders.set(normalized, (typeof entry === "object" && entry?.header) || defaultHeader);
  }

  const scanned = walkSourceFiles(root);
  const scannedPaths = new Set(scanned.map((full) => toPosix(path.relative(root, full))));
  let verified = 0;

  for (const rel of [...manifestPaths].sort()) {
    const full = fromPosix(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      violations.push(`manifest file does not exist: ${rel}`);
      continue;
    }
    const text = fs.readFileSync(full, "utf8");
    const header = manifestHeaders.get(rel);
    const expected = `SPDX-License-Identifier: ${header}`;
    const headerLines = text.split(/\r?\n/).slice(0, 10);
    if (!headerLines.some((line) => line.includes(expected))) {
      violations.push(`missing proprietary header (${header}): ${rel}`);
      continue;
    }
    verified++;
  }

  const markers = new Set([DEFAULT_LICENSE]);
  for (const header of manifestHeaders.values()) markers.add(header);
  for (const rel of [...scannedPaths].sort()) {
    if (manifestPaths.has(rel)) continue;
    const text = fs.readFileSync(fromPosix(root, rel), "utf8");
    for (const marker of markers) {
      if (text.includes(marker)) {
        violations.push(`proprietary marker appears in unlisted file: ${rel}`);
        break;
      }
    }
  }

  if (violations.length > 0) {
    console.error("SPDX boundary guard failed:");
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exit(1);
  }

  console.log(
    `SPDX boundary guard passed: ${verified} proprietary file(s) verified, ` +
      `${scanned.length} source file(s) scanned, no unlisted markers.`,
  );
}

main();
