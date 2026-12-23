/**
 * Canonical FQBN (Fully Qualified Board Name) helpers.
 *
 * An Arduino FQBN has the shape `vendor:arch:board[:key=value,key=value]`.
 * These helpers are pure and shared by the UI, diagnostics, pin scanner and
 * board pinout modules so the parsing rules live in exactly one place.
 */

export type BoardFamily =
  | "esp32s3"
  | "esp32"
  | "esp8266"
  | "rp2040"
  | "stm32"
  | "uno"
  | "generic";

export function getBaseFqbn(fqbn: string): string {
  if (!fqbn) return "";
  return fqbn.trim().split(":").slice(0, 3).join(":");
}

export function constructFullFqbn(baseFqbn: string, options?: Record<string, string>): string {
  const base = getBaseFqbn(baseFqbn);
  if (!base) return "";
  if (!options || typeof options !== "object") return base;
  const pairs = Object.entries(options)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${v}`);
  return pairs.length > 0 ? `${base}:${pairs.join(",")}` : base;
}

export function parseFqbnOptions(fullFqbn: string): {
  baseFqbn: string;
  options: Record<string, string>;
} {
  if (!fullFqbn) return { baseFqbn: "", options: {} };
  const parts = fullFqbn.split(":");
  const baseFqbn = parts.slice(0, 3).join(":");
  const options: Record<string, string> = {};
  if (parts.length > 3) {
    for (const pair of parts.slice(3).join(":").split(",")) {
      const [k, v] = pair.split("=");
      if (k && v) options[k] = v;
    }
  }
  return { baseFqbn, options };
}

export function extractPlatformId(fqbn: string): string {
  const parts = fqbn
    .trim()
    .split(":")
    .map((p) => p.trim());
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    return "";
  }
  return `${parts[0]}:${parts[1]}`;
}

export function detectBoardFamily(fqbnOrName: string): BoardFamily {
  const lower = fqbnOrName.trim().toLowerCase();
  if (!lower) return "generic";
  if (lower.includes("esp32s3") || lower.includes("esp32-s3")) return "esp32s3";
  if (lower.includes("esp32")) return "esp32";
  if (lower.includes("esp8266")) return "esp8266";
  if (lower.includes("rp2040") || lower.includes("pico")) return "rp2040";
  if (lower.includes("stm32")) return "stm32";
  if (
    lower.includes("arduino:avr") ||
    lower.includes(":avr:") ||
    lower.includes("uno") ||
    lower.includes("nano") ||
    lower.includes("mega") ||
    lower.includes("leonardo")
  ) {
    return "uno";
  }
  return "generic";
}

const SPECIFIC_VARIANT_PATTERNS: ReadonlyArray<{ token: string; re: RegExp }> = [
  { token: "esp32cam", re: /\besp32[\s_-]*cam\b|\bai[\s_-]*thinker\b/i },
  { token: "esp32s3", re: /\besp32[\s_-]*s3\b/i },
  { token: "esp32s2", re: /\besp32[\s_-]*s2\b/i },
  { token: "esp32c6", re: /\besp32[\s_-]*c6\b/i },
  { token: "esp32c3", re: /\besp32[\s_-]*c3\b/i },
  { token: "esp32h2", re: /\besp32[\s_-]*h2\b/i },
  { token: "esp32c2", re: /\besp32[\s_-]*c2\b/i },
  { token: "rpipicow", re: /\bpico[\s_-]*w\b|\brpipicow\b/i },
  { token: "rpipico", re: /\brpi[\s_-]*pico\b|\brpipico\b/i },
  { token: "nodemcuv2", re: /\bnodemcuv2\b|\bnodemcu\b/i },
  { token: "d1_mini", re: /\bd1[\s_-]*mini\b/i },
  { token: "mega", re: /\bmega(?:2560)?\b/i },
  { token: "nano", re: /\bnano\b/i },
  { token: "leonardo", re: /\bleonardo\b/i },
  { token: "micro", re: /\bmicro\b/i },
];

export function detectBoardVariantToken(fqbnOrHint: string): string | null {
  const raw = fqbnOrHint.trim();
  if (!raw) return null;
  for (const entry of SPECIFIC_VARIANT_PATTERNS) {
    if (entry.re.test(raw)) return entry.token;
  }
  const boardSeg = raw.split(":")[2]?.trim().toLowerCase() ?? "";
  if (boardSeg === "esp32cam") return "esp32cam";
  if (boardSeg === "esp32s3") return "esp32s3";
  if (boardSeg === "esp32c3") return "esp32c3";
  if (boardSeg === "esp32c6") return "esp32c6";
  if (boardSeg === "esp32s2") return "esp32s2";
  return null;
}

/**
 * Resolves the exact matching board from `boards` without silently substituting
 * a different variant (e.g., never maps `esp32cam` to generic `esp32:esp32:esp32`).
 */
export function resolveBestMatchingBoard<T extends { name: string; fqbn: string }>(
  boards: ReadonlyArray<T>,
  hint: string
): T | null {
  const cleanHint = hint.trim();
  if (!cleanHint || boards.length === 0) return null;
  const hintLower = cleanHint.toLowerCase();
  const hintBase = getBaseFqbn(cleanHint).toLowerCase();

  const exactFqbn =
    boards.find((b) => b.fqbn.toLowerCase() === hintLower) ??
    (hintBase.split(":").length === 3
      ? boards.find((b) => getBaseFqbn(b.fqbn).toLowerCase() === hintBase)
      : undefined);
  if (exactFqbn) return exactFqbn;

  const exactName = boards.find((b) => b.name.trim().toLowerCase() === hintLower);
  if (exactName) return exactName;

  const variant = detectBoardVariantToken(cleanHint);
  if (variant) {
    const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
    const variantNorm = norm(variant);
    const byVariant =
      boards.find((b) => norm(b.fqbn).includes(variantNorm)) ??
      boards.find((b) => norm(b.name).includes(variantNorm));
    return byVariant ?? null;
  }

  const family = detectBoardFamily(cleanHint);
  if (family === "generic") return null;
  const matchToken = family === "uno" ? "avr" : family;
  return (
    (family === "uno"
      ? boards.find((b) => getBaseFqbn(b.fqbn).toLowerCase() === "arduino:avr:uno")
      : undefined) ??
    boards.find((b) => b.fqbn.toLowerCase().includes(matchToken)) ??
    boards.find((b) => b.name.toLowerCase().includes(matchToken)) ??
    null
  );
}

export interface SketchProfileOptions {
  fqbn: string;
  platformVersion?: string | null | undefined;
  profileName?: string | undefined;
}

export function buildSketchYaml(opts: SketchProfileOptions): string {
  const cleanFqbn = opts.fqbn.trim();
  const platformId = extractPlatformId(cleanFqbn);
  if (!cleanFqbn || !platformId) {
    throw new Error("A valid board FQBN (vendor:arch:board) is required to generate sketch.yaml.");
  }

  const rawProfile = (opts.profileName ?? "default").trim();
  const profileName = /^[A-Za-z0-9_-]+$/.test(rawProfile) ? rawProfile : "default";
  const ver = opts.platformVersion?.trim();
  const platformLine = ver ? `${platformId} (${ver})` : platformId;

  return [
    "# Reproducible Arduino CLI build profile generated by FlashCode IDE",
    "profiles:",
    `  ${profileName}:`,
    `    fqbn: ${cleanFqbn}`,
    "    platforms:",
    `      - platform: ${platformLine}`,
    `default_profile: ${profileName}`,
    "",
  ].join("\n");
}
