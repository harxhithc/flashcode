#!/usr/bin/env node
/**
 * Duplicate-helper guard for Rust production code.
 * Normalizes Rust function bodies (identifiers -> ID, literals -> LIT),
 * hashes with SHA-256 (first 16 hex chars), and detects cross-file clones
 * via exact normalized hash or >= 0.90 token-bigram similarity.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");

const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn",
  "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
  "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return",
  "self", "Self", "static", "struct", "super", "trait", "true", "type",
  "unsafe", "use", "where", "while",
]);

function parseArgs(argv) {
  const args = {
    root: defaultRoot,
    baseline: null,
    threshold: 0.9,
    minTokens: 40,
    report: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--baseline") args.baseline = path.resolve(argv[++i] ?? "");
    else if (arg === "--threshold") args.threshold = Number(argv[++i] ?? "0.9");
    else if (arg === "--min-tokens") args.minTokens = Number(argv[++i] ?? "40");
    else if (arg === "--report") args.report = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/check-duplicate-helpers.mjs [--root <dir>] [--baseline <file>] [--threshold <0-1>] [--min-tokens <n>] [--report]"
      );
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

function isTestPath(rel) {
  return (
    rel.includes("/tests/") ||
    rel.endsWith("_tests.rs") ||
    rel.endsWith("/tests.rs") ||
    rel.endsWith("/test.rs")
  );
}

function walkRustFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkRustFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith(".rs")) out.push(full);
  }
  return out;
}

function skipRawString(source, i) {
  if (i > 0 && /[A-Za-z0-9_]/.test(source[i - 1])) return -1;
  let j = i;
  if (source[j] === "b" || source[j] === "c") j++;
  if (source[j] !== "r") return -1;
  j++;
  let hashes = 0;
  while (source[j] === "#") {
    hashes++;
    j++;
  }
  if (source[j] !== '"') return -1;
  j++;
  while (j < source.length) {
    if (source[j] === '"') {
      let k = j + 1;
      let count = 0;
      while (count < hashes && source[k] === "#") {
        count++;
        k++;
      }
      if (count === hashes) return k;
    }
    j++;
  }
  return source.length;
}

function tokenizeRust(source) {
  const tokens = [];
  let i = 0;
  let line = 1;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < len && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === "\n") line++;
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    const rawEnd = skipRawString(source, i);
    if (rawEnd !== -1) {
      for (let k = i; k < rawEnd; k++) if (source[k] === "\n") line++;
      tokens.push({ norm: "LIT", raw: "LIT", line });
      i = rawEnd;
      continue;
    }
    if (ch === '"' || ((ch === "b" || ch === "c") && next === '"')) {
      if (ch !== '"') i++;
      i++;
      while (i < len) {
        if (source[i] === "\n") line++;
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      tokens.push({ norm: "LIT", raw: "LIT", line });
      continue;
    }
    if (ch === "'") {
      let charEnd = -1;
      if (next === "\\") {
        let j = i + 2;
        if (source[j] === "x") j += 3;
        else if (source[j] === "u") {
          const close = source.indexOf("}", j);
          j = close >= 0 ? close + 1 : j + 1;
        } else j += 1;
        if (source[j] === "'") charEnd = j + 1;
      } else if (next !== undefined && next !== "'" && next !== "\n" && source[i + 2] === "'") {
        charEnd = i + 3;
      }
      if (charEnd !== -1) {
        tokens.push({ norm: "LIT", raw: "LIT", line });
        i = charEnd;
        continue;
      }
      // lifetime
      tokens.push({ norm: "'", raw: "'", line });
      i++;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[0-9A-Za-z_.]/.test(source[j])) j++;
      tokens.push({ norm: "LIT", raw: "LIT", line });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(source[j])) j++;
      const word = source.slice(i, j);
      const norm = RUST_KEYWORDS.has(word) ? word : "ID";
      tokens.push({ norm, raw: word, line });
      i = j;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (["->", "=>", "::", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/=", ".."].includes(two)) {
      tokens.push({ norm: two, raw: two, line });
      i += 2;
      continue;
    }
    tokens.push({ norm: ch, raw: ch, line });
    i++;
  }
  return tokens;
}

function isCfgTestAttr(tokens, idx) {
  // Check backwards for #[cfg(test)] immediately preceding current item
  let j = idx - 1;
  while (j >= 0 && tokens[j].raw === "]") {
    let depth = 1;
    j--;
    while (j >= 0 && depth > 0) {
      if (tokens[j].raw === "]") depth++;
      else if (tokens[j].raw === "[") depth--;
      j--;
    }
    const attrSlice = tokens.slice(j + 2, idx).map((t) => t.raw).join("");
    if (attrSlice.includes("cfg(test)")) return true;
    if (j >= 0 && tokens[j].raw === "#") j--;
    else break;
  }
  return false;
}

function extractFunctions(relPath, source, minTokens) {
  const tokens = tokenizeRust(source);
  const fns = [];
  let i = 0;
  let braceDepth = 0;
  let testModuleDepth = -1;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.raw === "mod" && tokens[i + 1]?.norm === "ID" && tokens[i + 2]?.raw === "{") {
      if (testModuleDepth === -1 && isCfgTestAttr(tokens, i)) {
        testModuleDepth = braceDepth + 1;
      }
      braceDepth++;
      i += 3;
      continue;
    }
    if (tok.raw === "{") {
      braceDepth++;
      i++;
      continue;
    }
    if (tok.raw === "}") {
      if (testModuleDepth !== -1 && braceDepth === testModuleDepth) {
        testModuleDepth = -1;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }

    if (
      testModuleDepth === -1 &&
      tok.raw === "fn" &&
      tokens[i + 1]?.norm === "ID" &&
      !isCfgTestAttr(tokens, i)
    ) {
      const name = tokens[i + 1].raw;
      const line = tok.line;
      let j = i + 2;
      let parenDepth = 0;
      let angleDepth = 0;
      while (j < tokens.length) {
        const t = tokens[j].raw;
        if (t === "(") parenDepth++;
        else if (t === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (t === "<" && parenDepth === 0) angleDepth++;
        else if (t === ">" && parenDepth === 0) angleDepth = Math.max(0, angleDepth - 1);
        else if (t === ";" && parenDepth === 0 && angleDepth === 0) break;
        else if (t === "{" && parenDepth === 0 && angleDepth === 0) {
          let k = j + 1;
          let depth = 1;
          while (k < tokens.length && depth > 0) {
            if (tokens[k].raw === "{") depth++;
            else if (tokens[k].raw === "}") depth--;
            k++;
          }
          const bodyTokens = tokens.slice(j, k).map((x) => x.norm);
          if (bodyTokens.length >= minTokens) {
            const joined = bodyTokens.join(" ");
            const fingerprint = crypto
              .createHash("sha256")
              .update(joined)
              .digest("hex")
              .slice(0, 16);
            const bigrams = new Set();
            for (let b = 0; b + 2 < bodyTokens.length; b++) {
              bigrams.add(`${bodyTokens[b]}\0${bodyTokens[b + 1]}\0${bodyTokens[b + 2]}`);
            }
            fns.push({ path: relPath, name, line, len: bodyTokens.length, fingerprint, bigrams });
          }
          break;
        }
        j++;
      }
    }
    i++;
  }
  return fns;
}

function jaccardSimilarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const item of small) {
    if (large.has(item)) intersection++;
  }
  return intersection / (a.size + b.size - intersection);
}

function loadAllowlist(baselinePath) {
  const allowedFingerprints = new Set();
  const allowedPairs = new Set();
  if (!baselinePath || !fs.existsSync(baselinePath)) {
    return { allowedFingerprints, allowedPairs, invalidEntries: [] };
  }
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const entries = Array.isArray(baseline.duplicateAllowlist) ? baseline.duplicateAllowlist : [];
  const invalidEntries = [];
  for (const entry of entries) {
    if (!entry || typeof entry.reason !== "string" || entry.reason.trim() === "") {
      invalidEntries.push("duplicateAllowlist entry is missing a non-empty reason");
      continue;
    }
    if (typeof entry.fingerprint === "string" && entry.fingerprint.trim() !== "") {
      allowedFingerprints.add(entry.fingerprint.trim());
    } else if (Array.isArray(entry.members) && entry.members.length === 2) {
      const sorted = [...entry.members].map((m) => `${m.path}:${m.function}`).sort();
      allowedPairs.add(sorted.join("||"));
    } else {
      invalidEntries.push(`duplicateAllowlist entry "${entry.reason}" needs fingerprint or 2 members`);
    }
  }
  return { allowedFingerprints, allowedPairs, invalidEntries };
}

function isAllowedClone(a, b, allowlist) {
  if (a.fingerprint === b.fingerprint && allowlist.allowedFingerprints.has(a.fingerprint)) {
    return true;
  }
  if (
    allowlist.allowedFingerprints.has(a.fingerprint) &&
    allowlist.allowedFingerprints.has(b.fingerprint)
  ) {
    return true;
  }
  const pairKey = [`${a.path}:${a.name}`, `${b.path}:${b.name}`].sort().join("||");
  return allowlist.allowedPairs.has(pairKey);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const srcRoot = path.join(args.root, "src-tauri", "src");
  const baselinePath =
    args.baseline ?? path.join(args.root, "scripts", "architecture-baseline.json");
  const allowlist = loadAllowlist(baselinePath);

  if (allowlist.invalidEntries.length > 0) {
    console.error("Duplicate-helper guard failed (invalid allowlist):");
    for (const msg of allowlist.invalidEntries) console.error(`  - ${msg}`);
    process.exit(1);
  }

  const files = walkRustFiles(srcRoot)
    .map((full) => ({ full, rel: toPosix(path.relative(args.root, full)) }))
    .filter(({ rel }) => !isTestPath(rel))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  const allFns = [];
  for (const file of files) {
    const src = fs.readFileSync(file.full, "utf8");
    allFns.push(...extractFunctions(file.rel, src, args.minTokens));
  }

  const clones = [];
  const seenPairs = new Set();

  // Fast pass: exact normalized fingerprint matches across distinct files.
  const byHash = new Map();
  for (const fn of allFns) {
    if (!byHash.has(fn.fingerprint)) byHash.set(fn.fingerprint, []);
    byHash.get(fn.fingerprint).push(fn);
  }
  for (const group of byHash.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (a.path === b.path) continue;
        const key = [`${a.path}:${a.line}`, `${b.path}:${b.line}`].sort().join("|");
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        clones.push({ a, b, similarity: 1.0, kind: "exact" });
      }
    }
  }

  // Fuzzy pass: trigram Jaccard similarity >= threshold across distinct files.
  // Use inverted index on a sample of rare-ish trigrams to stay linear on clean trees.
  const posting = new Map();
  for (let idx = 0; idx < allFns.length; idx++) {
    for (const gram of allFns[idx].bigrams) {
      let list = posting.get(gram);
      if (!list) {
        list = [];
        posting.set(gram, list);
      }
      list.push(idx);
    }
  }
  const candidateShared = new Map();
  for (const list of posting.values()) {
    if (list.length < 2 || list.length > 25) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const aIdx = list[i];
        const bIdx = list[j];
        if (allFns[aIdx].path === allFns[bIdx].path) continue;
        const pk = `${aIdx}:${bIdx}`;
        candidateShared.set(pk, (candidateShared.get(pk) ?? 0) + 1);
      }
    }
  }
  for (const [pk, sharedCount] of candidateShared) {
    const [aIdx, bIdx] = pk.split(":").map(Number);
    const a = allFns[aIdx];
    const b = allFns[bIdx];
    const maxPossible = sharedCount / Math.max(1, Math.min(a.bigrams.size, b.bigrams.size));
    if (maxPossible < args.threshold) continue;
    const key = [`${a.path}:${a.line}`, `${b.path}:${b.line}`].sort().join("|");
    if (seenPairs.has(key)) continue;
    const sim = jaccardSimilarity(a.bigrams, b.bigrams);
    if (sim >= args.threshold) {
      seenPairs.add(key);
      clones.push({ a, b, similarity: sim, kind: "similar" });
    }
  }

  const unallowed = clones.filter((c) => !isAllowedClone(c.a, c.b, allowlist));
  const allowedCount = clones.length - unallowed.length;

  if (args.report || unallowed.length > 0) {
    const list = args.report ? clones : unallowed;
    for (const c of list) {
      const tag = isAllowedClone(c.a, c.b, allowlist) ? "ALLOWLISTED" : "FAIL";
      const pct = (c.similarity * 100).toFixed(1);
      console.error(
        `  [${tag}] ${c.kind} (${pct}%) fp=${c.a.fingerprint}/${c.b.fingerprint} ` +
          `${c.a.path}:${c.a.line} (${c.a.name}, ${c.a.len} tok) <-> ` +
          `${c.b.path}:${c.b.line} (${c.b.name}, ${c.b.len} tok)`
      );
    }
  }

  if (unallowed.length > 0 && !args.report) {
    console.error(
      `Duplicate-helper guard failed: ${unallowed.length} unallowlisted cross-file clone(s) ` +
        `(threshold=${args.threshold}, minTokens=${args.minTokens}).`
    );
    process.exit(1);
  }

  console.log(
    `Duplicate-helper guard passed: scanned ${files.length} Rust files (${allFns.length} fn bodies >= ${args.minTokens} tok); ` +
      `${allowedCount} allowlisted clone(s), 0 new clones (threshold=${args.threshold}).`
  );
}

main();
