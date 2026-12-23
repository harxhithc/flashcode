#!/usr/bin/env node
/**
 * Bundle chunk assertion guard.
 * Verifies that Vite's production output contains non-empty assets for each
 * configured manual chunk group (preload-helper, monaco-vendor, icons-vendor).
 * Prefers dist/.vite/manifest.json when present; falls back to dist/assets/.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const DEFAULT_CHUNKS = ["preload-helper", "monaco-vendor", "icons-vendor"];

function parsePositiveKb(flag, raw) {
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) {
    console.error(`Invalid value for ${flag}: ${raw}`);
    process.exit(1);
  }
  return val;
}

function parseArgs(argv) {
  const args = {
    root: defaultRoot,
    dist: null,
    chunks: DEFAULT_CHUNKS,
    maxIndexRawKb: null,
    maxIndexGzKb: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") args.root = path.resolve(argv[++i] ?? "");
    else if (arg === "--dist") args.dist = path.resolve(argv[++i] ?? "");
    else if (arg === "--chunks") {
      args.chunks = String(argv[++i] ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
    } else if (arg === "--max-index-raw-kb") {
      args.maxIndexRawKb = parsePositiveKb(arg, argv[++i]);
    } else if (arg === "--max-index-gz-kb") {
      args.maxIndexGzKb = parsePositiveKb(arg, argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/check-bundle-chunks.mjs [--root <dir>] [--dist <dir>] [--chunks <csv>] [--max-index-raw-kb <kb>] [--max-index-gz-kb <kb>]"
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const distDir = args.dist ?? path.join(args.root, "dist");
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
    console.error(`Bundle chunk guard failed: dist directory not found: ${distDir}`);
    process.exit(1);
  }

  const manifestPath = path.join(distDir, ".vite", "manifest.json");
  let source = "assets";
  const jsFiles = [];

  if (fs.existsSync(manifestPath) && fs.statSync(manifestPath).isFile()) {
    source = "manifest";
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const seen = new Set();
    for (const entry of Object.values(manifest)) {
      const file = entry?.file;
      if (typeof file !== "string" || !file.endsWith(".js") || seen.has(file)) continue;
      seen.add(file);
      const full = path.join(distDir, ...file.split("/"));
      const size = fs.existsSync(full) ? fs.statSync(full).size : 0;
      jsFiles.push({ name: path.basename(file), file, full, size });
    }
  } else {
    const assetsDir = path.join(distDir, "assets");
    if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory()) {
      console.error(`Bundle chunk guard failed: missing ${manifestPath} and ${assetsDir}`);
      process.exit(1);
    }
    for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
      const full = path.join(assetsDir, entry.name);
      jsFiles.push({
        name: entry.name,
        file: `assets/${entry.name}`,
        full,
        size: fs.statSync(full).size,
      });
    }
  }

  const missing = [];
  const matched = [];
  for (const chunk of args.chunks) {
    const escaped = chunk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(`(?:^|/)${escaped}(?:-[^/]+)?\\.js$`);
    const hits = jsFiles.filter((f) => rx.test(f.file) && f.size > 0);
    if (hits.length === 0) {
      missing.push(chunk);
    } else {
      matched.push({ chunk, files: hits });
    }
  }

  if (missing.length > 0) {
    console.error(
      `Bundle chunk guard failed (${source}): missing or empty chunk group(s): ${missing.join(", ")}`
    );
    process.exit(1);
  }

  const indexFiles = jsFiles.filter((f) => /(?:^|\/)index(?:-[^/]+)?\.js$/.test(f.file) && f.size > 0);
  if ((args.maxIndexRawKb !== null || args.maxIndexGzKb !== null) && indexFiles.length === 0) {
    console.error(`Bundle chunk guard failed (${source}): missing index-*.js entry chunk.`);
    process.exit(1);
  }
  const indexRawBytes = indexFiles.reduce((s, f) => s + f.size, 0);
  const indexGzBytes = indexFiles.reduce(
    (s, f) => s + zlib.gzipSync(fs.readFileSync(f.full), { level: 9 }).length,
    0
  );
  const indexRawKb = indexRawBytes / 1024;
  const indexGzKb = indexGzBytes / 1024;
  if (args.maxIndexRawKb !== null && indexRawKb > args.maxIndexRawKb) {
    console.error(
      `Bundle chunk guard failed (${source}): index raw ${indexRawKb.toFixed(1)}KB exceeds max ${args.maxIndexRawKb}KB.`
    );
    process.exit(1);
  }
  if (args.maxIndexGzKb !== null && indexGzKb > args.maxIndexGzKb) {
    console.error(
      `Bundle chunk guard failed (${source}): index gz ${indexGzKb.toFixed(1)}KB exceeds max ${args.maxIndexGzKb}KB.`
    );
    process.exit(1);
  }

  const parts = matched.map(({ chunk, files }) => {
    const totalBytes = files.reduce((s, f) => s + f.size, 0);
    return `${chunk}=${(totalBytes / 1024).toFixed(1)}KB`;
  });
  if (indexFiles.length > 0) {
    const rawLimit = args.maxIndexRawKb !== null ? `/${args.maxIndexRawKb}KB` : "";
    const gzLimit = args.maxIndexGzKb !== null ? `/${args.maxIndexGzKb}KB` : "";
    parts.push(`index-raw=${indexRawKb.toFixed(1)}KB${rawLimit}`);
    parts.push(`index-gz=${indexGzKb.toFixed(1)}KB${gzLimit}`);
  }
  console.log(`Bundle chunk guard passed (${source}): ${parts.join(", ")}.`);
}

main();
