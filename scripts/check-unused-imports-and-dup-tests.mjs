#!/usr/bin/env node
/**
 * Test hygiene guard for src/services/**\/*.test.mjs:
 *  - Detects unused named/default/namespace ESM imports.
 *  - Detects duplicate test("...") / it("...") titles within the same file.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");

function parseArgs(argv) {
  const args = { root: defaultRoot, mode: "enforce" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--mode") args.mode = argv[++i] ?? "enforce";
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-unused-imports-and-dup-tests.mjs [--root <dir>] [--mode enforce|warn]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  if (!["enforce", "warn"].includes(args.mode)) {
    console.error(`Invalid --mode "${args.mode}"`);
    process.exit(1);
  }
  return args;
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function walkTests(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTests(full, out);
    else if (entry.isFile() && entry.name.endsWith(".test.mjs")) out.push(full);
  }
  return out;
}

function extractImportedNames(clause) {
  const names = [];
  const trimmed = clause.trim();
  if (!trimmed) return names;

  const braceStart = trimmed.indexOf("{");
  const braceEnd = trimmed.lastIndexOf("}");
  let rest = trimmed;
  if (braceStart >= 0 && braceEnd > braceStart) {
    const inside = trimmed.slice(braceStart + 1, braceEnd);
    for (const part of inside.split(",")) {
      const cleaned = part.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").trim();
      if (!cleaned) continue;
      const tokens = cleaned.split(/\s+as\s+/);
      const local = (tokens[1] ?? tokens[0]).trim();
      if (local && local !== "type") names.push(local);
    }
    rest = (trimmed.slice(0, braceStart) + " " + trimmed.slice(braceEnd + 1)).trim();
  }

  for (const part of rest.split(",")) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    const nsMatch = cleaned.match(/^\*\s+as\s+(\w+)$/);
    if (nsMatch) names.push(nsMatch[1]);
    else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) names.push(cleaned);
  }
  return names;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const testRoot = path.join(args.root, "src", "services");
  const files = walkTests(testRoot).sort();
  const unusedImports = [];
  const duplicateTests = [];

  for (const full of files) {
    const rel = toPosix(path.relative(args.root, full));
    const source = fs.readFileSync(full, "utf8");

    // Collect static imports (skip type-only imports)
    const importRegex = /^import\s+(?!type\b)([\s\S]*?)\s+from\s+["'][^"']+["'];?/gm;
    const imports = [];
    let bodyWithoutImports = source;
    let m;
    while ((m = importRegex.exec(source)) !== null) {
      const names = extractImportedNames(m[1]);
      for (const name of names) imports.push(name);
      bodyWithoutImports = bodyWithoutImports.replace(m[0], " ".repeat(m[0].length));
    }

    // Strip line/block comments before usage check
    const codeOnly = bodyWithoutImports
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");

    for (const name of new Set(imports)) {
      const usageRe = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(name)}(?![A-Za-z0-9_$])`);
      if (!usageRe.test(codeOnly)) {
        unusedImports.push(`${rel}: unused import "${name}"`);
      }
    }

    // Detect duplicate test titles
    const titleCounts = new Map();
    const titleRegex = /\b(?:test|it)\s*\(\s*(["'`])((?:\\.|(?!\1).)+)\1/g;
    while ((m = titleRegex.exec(codeOnly)) !== null) {
      const title = m[2];
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    }
    for (const [title, count] of titleCounts) {
      if (count > 1) {
        duplicateTests.push(`${rel}: duplicate test title (${count}x) "${title}"`);
      }
    }
  }

  const total = unusedImports.length + duplicateTests.length;
  if (total > 0) {
    const label = args.mode === "enforce" ? "failed" : "warnings";
    console[args.mode === "enforce" ? "error" : "warn"](
      `Test hygiene check ${label}: ${unusedImports.length} unused import(s), ` +
        `${duplicateTests.length} duplicate test title(s) across ${files.length} test files.`,
    );
    for (const item of unusedImports) console[args.mode === "enforce" ? "error" : "warn"](`  - ${item}`);
    for (const item of duplicateTests) console[args.mode === "enforce" ? "error" : "warn"](`  - ${item}`);
    if (args.mode === "enforce") process.exit(1);
    return;
  }

  console.log(
    `Test hygiene check passed: 0 unused imports, 0 duplicate test titles across ${files.length} test files.`,
  );
}

main();
