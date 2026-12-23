#!/usr/bin/env node
/**
 * Static orphan-file guard over src/ (TS/TSX/JS/MJS).
 * Reports production files with zero inbound static relative imports outside entrypoints.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const EXTS = [".ts", ".tsx", ".js", ".mjs"];
const ENTRYPOINTS = new Set(["src/index.tsx", "src/App.tsx"]);
const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
const DYNAMIC_IMPORT_RE = /import\(\s*["'](\.[^"']+)["']\s*\)/g;

function parseArgs(argv) {
  const args = { root: defaultRoot, mode: "warn" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--mode") args.mode = argv[++i] ?? "warn";
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-dead-exports.mjs [--root <dir>] [--mode warn|enforce]");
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

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && EXTS.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function resolveRel(fromFile, spec, knownSet, root) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    ...EXTS.map((ext) => base + ext),
    ...EXTS.map((ext) => path.join(base, "index" + ext)),
  ];
  for (const c of candidates) {
    const rel = toPosix(path.relative(root, c));
    if (knownSet.has(rel)) return rel;
  }
  return null;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const srcRoot = path.join(args.root, "src");
  const allFiles = walk(srcRoot).sort();
  const knownSet = new Set(allFiles.map((f) => toPosix(path.relative(args.root, f))));
  const inbound = new Map([...knownSet].map((rel) => [rel, 0]));

  for (const full of allFiles) {
    const text = fs.readFileSync(full, "utf8");
    for (const re of [IMPORT_RE, DYNAMIC_IMPORT_RE]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const target = resolveRel(full, m[1], knownSet, args.root);
        if (target) inbound.set(target, (inbound.get(target) ?? 0) + 1);
      }
    }
  }

  const orphans = [...knownSet]
    .filter((rel) => !rel.endsWith(".test.mjs") && !rel.endsWith(".d.ts"))
    .filter((rel) => !ENTRYPOINTS.has(rel))
    .filter((rel) => (inbound.get(rel) ?? 0) === 0)
    .sort();

  console.log(
    `Dead-export / orphan report (${args.mode} mode): ${orphans.length} unreferenced file(s) ` +
      `(scanned ${allFiles.length} src files).`,
  );
  for (const rel of orphans) console.log(`  - ${rel}`);

  if (args.mode === "enforce" && orphans.length > 0) {
    process.exit(1);
  }
}

main();
