#!/usr/bin/env node
/**
 * Import-direction guard for the Open-Core Rust boundary.
 * Core modules may only reference engine::agent_tools / engine::attachments inside
 * #[cfg(feature = "proprietary")] scopes; proprietary manifest files may always use them.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const PROPRIETARY_MODULES = ["agent_tools", "attachments"];

function parseArgs(argv) {
  const args = { root: defaultRoot, manifest: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--manifest") args.manifest = path.resolve(argv[++i] ?? "");
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/check-import-boundaries.mjs [--root <dir>] [--manifest <file>]");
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

function walkRustFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walkRustFiles(path.join(dir, entry.name), out);
    else if (entry.isFile() && entry.name.endsWith(".rs")) out.push(path.join(dir, entry.name));
  }
  return out;
}

function rawStringEnd(source, i) {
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

function blankChar(ch) {
  return ch === "\n" ? "\n" : " ";
}

/**
 * Produce two same-length views of Rust source:
 *  - sanitized: comments, strings and char literals replaced by spaces (newlines kept)
 *  - withoutComments: only comments replaced (strings kept so cfg feature names survive)
 * Both map 1:1 to source indices, which keeps line lookups aligned.
 */
function analyzeRust(source) {
  let sanitized = "";
  let withoutComments = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        sanitized += " ";
        withoutComments += " ";
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      sanitized += "  ";
      withoutComments += "  ";
      i += 2;
      while (i < source.length && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++;
          sanitized += "  ";
          withoutComments += "  ";
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth--;
          sanitized += "  ";
          withoutComments += "  ";
          i += 2;
        } else {
          const blank = blankChar(source[i]);
          sanitized += blank;
          withoutComments += blank;
          i++;
        }
      }
      continue;
    }
    const rawEnd = rawStringEnd(source, i);
    if (rawEnd !== -1) {
      for (let k = i; k < rawEnd; k++) {
        sanitized += blankChar(source[k]);
        withoutComments += source[k];
      }
      i = rawEnd;
      continue;
    }
    if (ch === '"' || ((ch === "b" || ch === "c") && next === '"')) {
      if (ch !== '"') {
        sanitized += " ";
        withoutComments += ch;
        i++;
      }
      sanitized += " ";
      withoutComments += '"';
      i++;
      while (i < source.length) {
        if (source[i] === "\\") {
          sanitized += " ";
          withoutComments += "\\";
          i++;
          if (i < source.length) {
            sanitized += blankChar(source[i]);
            withoutComments += source[i];
            i++;
          }
          continue;
        }
        if (source[i] === '"') {
          sanitized += " ";
          withoutComments += '"';
          i++;
          break;
        }
        sanitized += blankChar(source[i]);
        withoutComments += source[i];
        i++;
      }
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
        for (let k = i; k < charEnd; k++) {
          sanitized += blankChar(source[k]);
          withoutComments += source[k];
        }
        i = charEnd;
        continue;
      }
    }
    sanitized += ch;
    withoutComments += ch;
    i++;
  }
  return { sanitized, withoutComments };
}

function lineOfIndex(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function findAttributeRanges(sanitized) {
  const ranges = [];
  const pattern = /#!?\s*\[/g;
  let match;
  while ((match = pattern.exec(sanitized)) !== null) {
    const start = match.index;
    const open = sanitized.indexOf("[", start);
    let depth = 0;
    let end = -1;
    for (let j = open; j < sanitized.length; j++) {
      if (sanitized[j] === "[") depth++;
      else if (sanitized[j] === "]") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) break;
    ranges.push({ start, end });
    pattern.lastIndex = end + 1;
  }
  return ranges;
}

function blankRanges(text, ranges) {
  let out = "";
  let cursor = 0;
  for (const { start, end } of ranges) {
    out += text.slice(cursor, start);
    for (let i = start; i <= end; i++) out += blankChar(text[i]);
    cursor = end + 1;
  }
  return out + text.slice(cursor);
}

function isProprietaryCfgAttribute(attr) {
  if (!/^\s*#!?\s*\[\s*cfg\s*\(/.test(attr)) return false;
  const open = attr.indexOf("(");
  const close = attr.lastIndexOf(")");
  if (open < 0 || close < 0) return false;
  const body = attr.slice(open + 1, close);
  if (!/feature\s*=\s*"proprietary"/.test(body)) return false;
  const withoutNot = body.replace(/not\s*\(\s*feature\s*=\s*"proprietary"\s*\)/g, "");
  return /feature\s*=\s*"proprietary"/.test(withoutNot);
}

function pendingPrefixIsItem(prefix) {
  let text = prefix.replace(/^\s+/, "");
  text = text.replace(/^pub(?:\s*\([^)]*\))?\s*/, "");
  text = text.replace(/^(?:(?:async|unsafe|extern)\s+)*/, "");
  return /^(?:const|fn|struct|enum|union|impl|trait|mod|use|static|type|crate)\b/.test(text);
}

function computeGatedLines(codeLines, gateStartLines) {
  const gated = new Array(codeLines.length).fill(false);
  const braceStack = [];
  let pendingCfg = false;
  let pendingPrefix = "";
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < codeLines.length; i++) {
    if (gateStartLines.has(i + 1)) {
      pendingCfg = true;
      pendingPrefix = "";
    }
    const code = codeLines[i];
    if (code.trim() === "") {
      gated[i] = pendingCfg || braceStack.some(Boolean);
      continue;
    }

    const currentlyGated = pendingCfg || braceStack.some(Boolean);
    gated[i] = currentlyGated;
    let sawTerminator = false;
    for (let k = 0; k < code.length; k++) {
      const ch = code[k];
      if (pendingCfg) pendingPrefix += ch;
      if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === "{") {
        braceStack.push(currentlyGated);
        pendingCfg = false;
        pendingPrefix = "";
      } else if (ch === "}") {
        if (braceStack.length > 0) braceStack.pop();
        pendingCfg = false;
        pendingPrefix = "";
      } else if (ch === ";" && parenDepth === 0 && bracketDepth === 0) {
        sawTerminator = true;
      } else if (
        ch === "," &&
        parenDepth === 0 &&
        bracketDepth === 0 &&
        !pendingPrefixIsItem(pendingPrefix)
      ) {
        sawTerminator = true;
      }
    }
    if (pendingCfg && sawTerminator) {
      pendingCfg = false;
      pendingPrefix = "";
    }
  }
  return gated;
}

function findReferences(sanitized) {
  const found = new Map();
  const add = (index, module) => {
    const line = lineOfIndex(sanitized, index);
    const key = `${line}:${module}`;
    if (!found.has(key)) found.set(key, { line, module });
  };
  for (const match of sanitized.matchAll(/\bengine\s*::\s*(agent_tools|attachments)\b/g)) {
    add(match.index, match[1]);
  }
  for (const match of sanitized.matchAll(/\b(agent_tools|attachments)\s*::/g)) {
    add(match.index, match[1]);
  }
  for (const match of sanitized.matchAll(/\bmod\s+(agent_tools|attachments)\b/g)) {
    add(match.index, match[1]);
  }
  for (const group of sanitized.matchAll(/\bengine\s*::\s*\{([\s\S]*?)\}/g)) {
    const groupStart = group.index + group[0].indexOf("{") + 1;
    const inner = group[1];
    for (const match of inner.matchAll(/\b(agent_tools|attachments)\b/g)) {
      add(groupStart + match.index, match[1]);
    }
  }
  return [...found.values()].sort((a, b) => a.line - b.line || a.module.localeCompare(b.module));
}

function moduleDeclarationGated(codeLines, gateStartLines, modName) {
  const declPattern = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?mod\\s+${modName}\\s*;`);
  const index = codeLines.findIndex((line) => declPattern.test(line));
  if (index < 0) return { found: false, gated: false };
  let gated = gateStartLines.has(index + 1);
  for (let i = index - 1; i >= 0; i--) {
    if (gateStartLines.has(i + 1)) gated = true;
    if (codeLines[i].trim() === "") continue;
    break;
  }
  return { found: true, gated };
}

function analyzeSource(source) {
  const { sanitized, withoutComments } = analyzeRust(source);
  const attributes = findAttributeRanges(sanitized);
  const gateStartLines = new Set();
  for (const { start, end } of attributes) {
    if (isProprietaryCfgAttribute(withoutComments.slice(start, end + 1))) {
      gateStartLines.add(lineOfIndex(source, start));
    }
  }
  const maskedSanitized = blankRanges(sanitized, attributes);
  return {
    sanitized,
    codeLines: maskedSanitized.split(/\r?\n/),
    gateStartLines,
  };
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
  const proprietaryFiles = new Set(
    (Array.isArray(manifest.files) ? manifest.files : [])
      .map((entry) => (typeof entry === "string" ? entry : entry?.path))
      .filter((value) => typeof value === "string")
      .map((value) => toPosix(value.replace(/\\/g, "/")).replace(/^\.\//, "")),
  );

  const engineModPath = path.join(root, "src-tauri", "src", "engine", "mod.rs");
  if (fs.existsSync(engineModPath)) {
    const engineSource = fs.readFileSync(engineModPath, "utf8");
    const engine = analyzeSource(engineSource);
    for (const modName of PROPRIETARY_MODULES) {
      const state = moduleDeclarationGated(engine.codeLines, engine.gateStartLines, modName);
      if (!state.found) {
        violations.push(`engine/mod.rs is missing module declaration for \`${modName}\``);
      } else if (!state.gated) {
        violations.push(`engine/mod.rs: \`${modName}\` is not gated by #[cfg(feature = "proprietary")]`);
      }
    }
  }

  const rustFiles = [
    ...walkRustFiles(path.join(root, "src-tauri", "src")),
    ...walkRustFiles(path.join(root, "src-tauri", "tests")),
  ].sort();
  let referenceCount = 0;

  for (const full of rustFiles) {
    const source = fs.readFileSync(full, "utf8");
    const rel = toPosix(path.relative(root, full));
    const analysis = analyzeSource(source);
    const gatedLines = computeGatedLines(analysis.codeLines, analysis.gateStartLines);
    for (const ref of findReferences(analysis.sanitized)) {
      referenceCount++;
      if (proprietaryFiles.has(rel)) continue;
      if (gatedLines[ref.line - 1]) continue;
      violations.push(`${rel}:${ref.line} ungated reference to proprietary module \`${ref.module}\``);
    }
  }

  if (violations.length > 0) {
    console.error("Import boundary guard failed:");
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exit(1);
  }

  console.log(
    `Import boundary guard passed: ${rustFiles.length} Rust files scanned, ` +
      `${referenceCount} proprietary module reference(s) gated or inside manifest.`,
  );
}

main();
