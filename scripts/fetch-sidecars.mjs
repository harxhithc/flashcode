import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BIN_DIR = path.join(ROOT, "src-tauri", "binaries");
const MANIFEST_PATH = path.join(BIN_DIR, "manifest.json");

const resolveTriple = (platform, arch) => {
  if (platform === "win32") {
    return arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  if (platform === "linux") {
    return arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  throw new Error(`Unsupported host platform/arch for sidecar fetch: ${platform}/${arch}`);
};

const hostTriple = () => resolveTriple(process.platform, process.arch);

const isSafeArchiveEntry = (entryPath) => {
  if (!entryPath || entryPath.includes("\0") || path.isAbsolute(entryPath)) return false;
  const normalized = entryPath.replace(/\\/g, "/");
  if (/^[A-Za-z]:/.test(normalized) || normalized.startsWith("/")) return false;
  return !normalized.split("/").some((part) => part === "..");
};

const sha256Buffer = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

async function downloadVerified(url, expectedSha256) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} downloading ${url}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const actual = sha256Buffer(buf);
      if (actual !== expectedSha256.toLowerCase()) {
        throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
      }
      return buf;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        console.warn(`[sidecars] Attempt ${attempt} failed for ${url}, retrying...`);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw lastErr;
}

function extractArchiveEntry(archiveBuf, url, entryPath, outFile) {
  if (!isSafeArchiveEntry(entryPath)) {
    throw new Error(`Unsafe archive entry '${entryPath}' in ${url}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "flashcode-sidecar-"));
  try {
    const ext = url.endsWith(".zip") ? ".zip" : ".tar.gz";
    const archiveFile = path.join(tmpDir, `pkg${ext}`);
    const extractDir = path.join(tmpDir, "out");
    fs.mkdirSync(extractDir, { recursive: true });
    fs.writeFileSync(archiveFile, archiveBuf);

    if (ext === ".zip") {
      if (process.platform === "win32") {
        try {
          execFileSync("tar", ["-xf", archiveFile, "-C", extractDir]);
        } catch {
          execFileSync("powershell", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `Expand-Archive -LiteralPath '${archiveFile.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
          ]);
        }
      } else {
        execFileSync("unzip", ["-q", "-o", archiveFile, "-d", extractDir]);
      }
    } else {
      execFileSync("tar", ["-xzf", archiveFile, "-C", extractDir]);
    }

    const realExtractDir = fs.realpathSync(extractDir);
    const src = path.join(extractDir, entryPath);
    if (!fs.existsSync(src)) {
      throw new Error(`Expected entry '${entryPath}' not found inside ${url}`);
    }
    const stat = fs.lstatSync(src);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing non-regular sidecar entry '${entryPath}' inside ${url}`);
    }
    const realSrc = fs.realpathSync(src);
    if (!realSrc.startsWith(realExtractDir + path.sep)) {
      throw new Error(`Archive entry '${entryPath}' escaped extraction directory`);
    }
    fs.copyFileSync(realSrc, outFile);
    if (process.platform !== "win32") {
      fs.chmodSync(outFile, 0o755);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const fetchAll = argv.includes("--all");
  const force = argv.includes("--force");
  const targetIdx = argv.indexOf("--target");
  const explicitTarget = targetIdx >= 0 ? argv[targetIdx + 1] : null;
  if (targetIdx >= 0 && !explicitTarget) {
    throw new Error("Missing triple after --target");
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const availableTriples = [
    ...new Set(Object.values(manifest).flatMap((toolSpec) => Object.keys(toolSpec.targets || {}))),
  ];
  const targetTriples = fetchAll
    ? availableTriples
    : [explicitTarget || hostTriple()];

  for (const [toolName, toolSpec] of Object.entries(manifest)) {
    for (const triple of targetTriples) {
      const spec = toolSpec.targets?.[triple];
      if (!spec) {
        throw new Error(
          `No '${toolName}' sidecar entry for target '${triple}'. Available: ${Object.keys(toolSpec.targets || {}).join(", ")}`
        );
      }
      const outPath = path.join(BIN_DIR, spec.outputName);
      if (!force && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        console.log(`[sidecars] ${spec.outputName} already present (${toolName} v${toolSpec.version})`);
        continue;
      }
      console.log(`[sidecars] Fetching ${toolName} v${toolSpec.version} (${triple})...`);
      const buf = await downloadVerified(spec.url, spec.sha256);
      extractArchiveEntry(buf, spec.url, spec.archiveEntry, outPath);
      console.log(`[sidecars] Verified & installed ${spec.outputName}`);
    }
  }
}

main().catch((err) => {
  console.error("[sidecars] Failed:", err);
  process.exit(1);
});
