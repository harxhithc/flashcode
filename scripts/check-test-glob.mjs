#!/usr/bin/env node
/**
 * Guard that every frontend test file is covered by a declared Node test invocation
 * in both package.json and .github/workflows/ci.yml (and that both manifests agree).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");

function parseArgs(argv) {
  const args = { root: defaultRoot, package: null, ci: null, baseline: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--package") args.package = path.resolve(argv[++i] ?? "");
    else if (arg === "--ci") args.ci = path.resolve(argv[++i] ?? "");
    else if (arg === "--baseline") args.baseline = path.resolve(argv[++i] ?? "");
    else if (arg === "--no-baseline") args.baseline = false;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-test-glob.mjs [--root <dir>] [--package <file>] [--ci <file>] [--baseline <file>|--no-baseline]");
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

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, predicate, out);
    else if (entry.isFile() && predicate(entry.name, full)) out.push(full);
  }
  return out;
}

function tokenizeCommand(command) {
  const tokens = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ";" || ch === "|" || ch === "&") {
      if (current) {
        tokens.push(current);
        current = "";
      }
      if ((ch === "&" || ch === "|") && command[i + 1] === ch) {
        tokens.push(ch + ch);
        i++;
      } else {
        tokens.push(ch);
      }
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function extractTestInvocations(command) {
  const tokens = tokenizeCommand(command);
  const invocations = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "node" || tokens[i + 1] !== "--test") continue;
    const targets = [];
    let j = i + 2;
    while (j < tokens.length && !["&&", "||", ";", "|", "&"].includes(tokens[j])) {
      if (!tokens[j].startsWith("-")) targets.push(tokens[j]);
      j++;
    }
    invocations.push(targets);
    i = j - 1;
  }
  return invocations;
}

function normalizeTarget(target) {
  return target.replace(/\\/g, "/").replace(/^\.\//, "");
}

function globToRegExp(glob) {
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:[^/]+/)*";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (ch === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else {
        let cls = glob.slice(i + 1, end);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        re += `[${cls}]`;
        i = end;
      }
    } else if (/[.+^${}()|\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`${re}$`);
}

function targetMatcher(root, target) {
  const normalized = normalizeTarget(target);
  const hasMagic = normalized.includes("*") || normalized.includes("?") || normalized.includes("[");
  if (hasMagic) {
    const regex = globToRegExp(normalized);
    return (rel) => regex.test(rel);
  }
  const full = path.join(root, ...normalized.split("/"));
  if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
    const prefix = normalized.replace(/\/+$/, "") + "/";
    return (rel) => rel.startsWith(prefix) && rel.endsWith(".test.mjs");
  }
  return (rel) => rel === normalized;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = args.root;
  const packagePath = args.package ?? path.join(root, "package.json");
  const ciPath = args.ci ?? path.join(root, ".github", "workflows", "ci.yml");
  const violations = [];

  if (!fs.existsSync(packagePath)) {
    console.error(`Missing package.json: ${packagePath}`);
    process.exit(1);
  }
  if (!fs.existsSync(ciPath)) {
    console.error(`Missing CI workflow: ${ciPath}`);
    process.exit(1);
  }

  const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  const scripts = pkg.scripts ?? {};
  const packageInvocations = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== "string") continue;
    for (const targets of extractTestInvocations(command)) {
      if (targets.length === 0) {
        violations.push(`package.json script "${name}" declares node --test with no explicit target`);
      }
      packageInvocations.push({ source: `package.json script "${name}"`, targets });
    }
  }
  if (!packageInvocations.some((inv) => inv.source === 'package.json script "test"')) {
    violations.push('package.json script "test" does not invoke "node --test"');
  }

  const ciLines = fs.readFileSync(ciPath, "utf8").split(/\r?\n/);
  const ciInvocations = [];
  ciLines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) return;
    const idx = line.indexOf("node --test");
    if (idx < 0) return;
    let command = line.slice(idx).trim();
    command = command.replace(/^["']/, "").replace(/["']\s*$/, "");
    for (const targets of extractTestInvocations(command)) {
      if (targets.length === 0) {
        violations.push(`ci.yml line ${index + 1} declares node --test with no explicit target`);
      }
      ciInvocations.push({ source: `ci.yml line ${index + 1}`, targets });
    }
  });

  const keyOf = (inv) => inv.targets.map(normalizeTarget).join(" ");
  const countInvocations = (invocations) => {
    const counts = new Map();
    for (const inv of invocations) {
      const key = keyOf(inv);
      const existing = counts.get(key);
      if (existing) existing.count++;
      else counts.set(key, { count: 1, source: inv.source });
    }
    return counts;
  };
  const packageKeys = countInvocations(packageInvocations);
  const ciKeys = countInvocations(ciInvocations);
  for (const [key, entry] of packageKeys) {
    if ((ciKeys.get(key)?.count ?? 0) < entry.count) {
      violations.push(`CI workflow is missing test invocation from ${entry.source}: ${key}`);
    }
  }
  for (const [key, entry] of ciKeys) {
    if ((packageKeys.get(key)?.count ?? 0) < entry.count) {
      violations.push(`${entry.source} test invocation is not declared in package.json: ${key}`);
    }
  }

  const testDir = path.join(root, "src");
  const testFiles = walkFiles(testDir, (name) => name.endsWith(".test.mjs"))
    .map((full) => toPosix(path.relative(root, full)))
    .sort();
  const testFileSet = new Set(testFiles);

  for (const rel of testFiles) {
    if (!rel.startsWith("src/services/")) {
      violations.push(`test file is outside src/services/: ${rel}`);
    }
  }

  for (const inv of packageInvocations) {
    for (const rawTarget of inv.targets) {
      const normalized = normalizeTarget(rawTarget);
      const matches = targetMatcher(root, normalized);
      const matched = testFiles.filter(matches);
      if (matched.length === 0) {
        violations.push(`${inv.source} target "${normalized}" matches no test files`);
      }
    }
  }

  const declaredMatchers = [...new Set(packageInvocations.flatMap((inv) => inv.targets.map(normalizeTarget)))]
    .map((target) => targetMatcher(root, target));
  for (const rel of testFiles) {
    if (!declaredMatchers.some((matches) => matches(rel))) {
      violations.push(`unmatched test file (not covered by any declared test glob): ${rel}`);
    }
  }

  let baselineTests = [];
  const baselinePath = args.baseline === false
    ? null
    : (args.baseline ?? path.join(root, "scripts", "architecture-baseline.json"));
  if (baselinePath) {
    if (args.baseline && !fs.existsSync(baselinePath)) {
      violations.push(`missing baseline file: ${baselinePath}`);
    } else if (fs.existsSync(baselinePath)) {
      const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
      baselineTests = Array.isArray(baseline.testFiles) ? baseline.testFiles.map(toBaselinePath) : [];
      for (const rel of baselineTests) {
        if (!testFileSet.has(rel)) {
          violations.push(`baseline test file is missing (silent loss): ${rel}`);
        }
      }
    }
  }

  if (violations.length > 0) {
    console.error("Test glob guard failed:");
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exit(1);
  }

  console.log(
    `Test glob guard passed: ${testFiles.length} test file(s) under src/services, ` +
      `all matched by declared globs (package.json and ci.yml agree` +
      (baselinePath && fs.existsSync(baselinePath) ? `; ${baselineTests.length} baseline test file(s) present` : "") +
      ").",
  );
}

function toBaselinePath(value) {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
}

main();
