import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PACKAGE_JSON = path.join(ROOT, "package.json");
const TAURI_CONF = path.join(ROOT, "src-tauri", "tauri.conf.json");
const CARGO_TOML = path.join(ROOT, "src-tauri", "Cargo.toml");
const CARGO_LOCK = path.join(ROOT, "src-tauri", "Cargo.lock");

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: opts.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
}

function nextVersion(current, spec) {
  const match = current.match(SEMVER_RE);
  if (!match) {
    throw new Error(`Current version "${current}" is not valid SemVer.`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  if (!SEMVER_RE.test(spec)) {
    throw new Error(
      `Invalid release target "${spec}". Use patch, minor, major, or x.y.z[-prerelease].`,
    );
  }
  return spec;
}

function updateJsonVersion(filePath, version) {
  const raw = fs.readFileSync(filePath, "utf8");
  const next = raw.replace(
    /("version"\s*:\s*")[^"]+(")/,
    `$1${version}$2`,
  );
  if (next === raw) {
    throw new Error(`Could not find "version" field in ${path.relative(ROOT, filePath)}.`);
  }
  fs.writeFileSync(filePath, next, "utf8");
}

function updateCargoVersion(version) {
  const raw = fs.readFileSync(CARGO_TOML, "utf8");
  const next = raw.replace(
    /(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
    `$1${version}$2`,
  );
  if (next === raw) {
    throw new Error("Could not find [package] version in src-tauri/Cargo.toml.");
  }
  fs.writeFileSync(CARGO_TOML, next, "utf8");
}

function updateCargoLockVersion(version) {
  const raw = fs.readFileSync(CARGO_LOCK, "utf8");
  const next = raw.replace(
    /(\[\[package\]\]\r?\nname\s*=\s*"flashcode"\r?\nversion\s*=\s*")[^"]+(")/,
    `$1${version}$2`,
  );
  if (next === raw) {
    throw new Error("Could not find flashcode package entry in src-tauri/Cargo.lock.");
  }
  fs.writeFileSync(CARGO_LOCK, next, "utf8");
}

function main() {
  const spec = process.argv[2];
  if (!spec) {
    console.error("Usage: pnpm release <patch|minor|major|x.y.z[-prerelease]>");
    process.exit(1);
  }

  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (branch !== "master" && branch !== "main") {
    throw new Error(`Switch to master/main before releasing (currently on "${branch}").`);
  }
  if (run("git", ["status", "--porcelain"]).trim()) {
    throw new Error("Working tree has uncommitted changes. Commit or stash them first.");
  }

  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"));
  const current = pkg.version;
  const target = nextVersion(current, spec);
  const tag = `v${target}`;

  if (target === current) {
    throw new Error(`Version is already ${current}.`);
  }
  if (run("git", ["tag", "-l", tag]).trim()) {
    throw new Error(`Tag "${tag}" already exists locally.`);
  }
  if (run("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`]).trim()) {
    throw new Error(`Tag "${tag}" already exists on origin.`);
  }

  updateJsonVersion(PACKAGE_JSON, target);
  updateJsonVersion(TAURI_CONF, target);
  updateCargoVersion(target);
  updateCargoLockVersion(target);

  run(
    "git",
    [
      "add",
      "package.json",
      "src-tauri/tauri.conf.json",
      "src-tauri/Cargo.toml",
      "src-tauri/Cargo.lock",
    ],
    { inherit: true },
  );
  run("git", ["commit", "-m", `release: ${tag}`], { inherit: true });
  run("git", ["tag", tag], { inherit: true });
  run("git", ["push", "--atomic", "origin", branch, tag], { inherit: true });
  console.log(`Released ${tag} (${current} -> ${target}). GitHub Actions will CI, build, and publish.`);
}

try {
  main();
} catch (err) {
  console.error(`Release failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
