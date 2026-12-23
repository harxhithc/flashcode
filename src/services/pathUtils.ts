/**
 * Cross-platform path helpers for the FlashCode client.
 *
 * Sketch paths arrive from `arduino-cli`, native dialogs, and the browser
 * preview. They may use POSIX (`/`) or Windows (`\`) separators, so all string
 * path manipulation in the client goes through these helpers.
 */

export function normalizeSlashes(path: string): string {
  return path.replace(/\\/g, "/");
}

export function normalizePathKey(path: string, caseInsensitive = false): string {
  const cleaned = normalizeSlashes(path)
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "");
  return caseInsensitive ? cleaned.toLowerCase() : cleaned;
}

export function pathsEqual(a: string, b: string, caseInsensitive = false): boolean {
  if (!a || !b) return a === b;
  return normalizePathKey(a, caseInsensitive) === normalizePathKey(b, caseInsensitive);
}

export function getDirName(path: string): string {
  const normalized = normalizeSlashes(path).replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return "";
  return normalized.slice(0, idx);
}

export function getBaseName(path: string): string {
  const normalized = normalizeSlashes(path).replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx < 0 ? normalized : normalized.slice(idx + 1);
}

export function joinPath(...segments: string[]): string {
  const parts: string[] = [];
  for (const raw of segments) {
    if (!raw) continue;
    for (const piece of normalizeSlashes(raw).split("/")) {
      if (piece) parts.push(piece);
    }
  }
  const joined = parts.join("/");
  return normalizeSlashes(segments[0] ?? "").startsWith("/") ? `/${joined}` : joined;
}

export function stripExtension(path: string): string {
  const base = getBaseName(path);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return path;
  return path.slice(0, path.length - (base.length - dot));
}

/** Returns true for bundled virtual example sketch paths (`builtin/...`) that do not live on disk. */
export function isVirtualSketchPath(path: string): boolean {
  const normalized = normalizeSlashes(path).trim().replace(/^\/+/, "");
  return normalized === "builtin" || normalized.startsWith("builtin/");
}
