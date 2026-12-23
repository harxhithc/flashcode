import { isTauri } from "./utils.ts";
import { invokeCommand } from "./ipc.ts";
import { logger } from "./logger.ts";

export type BuildEdition = "community" | "full";

export interface BuildEditionInfo {
  edition: BuildEdition;
  proprietaryEnabled: boolean;
  features: string[];
}

export const COMMUNITY_EDITION: BuildEditionInfo = {
  edition: "community",
  proprietaryEnabled: false,
  features: [],
};

let cachedEdition: BuildEditionInfo | null = null;
let inflightEdition: Promise<BuildEditionInfo> | null = null;

/** Normalizes raw IPC payloads from `get_build_edition` with safe community fallback. */
export function parseBuildEditionInfo(raw: unknown): BuildEditionInfo {
  if (!raw || typeof raw !== "object") {
    return COMMUNITY_EDITION;
  }
  const rec = raw as Record<string, unknown>;
  const edition: BuildEdition = rec.edition === "full" ? "full" : "community";
  const proprietaryEnabled = edition === "full" && rec.proprietaryEnabled === true;
  const features = Array.isArray(rec.features)
    ? rec.features.filter((f): f is string => typeof f === "string" && f.length > 0)
    : [];

  return {
    edition,
    proprietaryEnabled,
    features,
  };
}

export function isFeatureEnabled(info: BuildEditionInfo, feature: string): boolean {
  return info.proprietaryEnabled && info.features.includes(feature);
}

/** Fetches and caches the compile-time build edition from Rust, defaulting safely to community outside Tauri. */
export async function getBuildEdition(): Promise<BuildEditionInfo> {
  if (cachedEdition) {
    return cachedEdition;
  }
  if (!isTauri()) {
    cachedEdition = COMMUNITY_EDITION;
    return cachedEdition;
  }
  if (inflightEdition) {
    return inflightEdition;
  }

  inflightEdition = (async () => {
    try {
      const raw = await invokeCommand<unknown>("get_build_edition");
      cachedEdition = parseBuildEditionInfo(raw);
      return cachedEdition;
    } catch (err: unknown) {
      logger.warn("edition", "get_build_edition failed, defaulting to community", err);
      cachedEdition = COMMUNITY_EDITION;
      return cachedEdition;
    } finally {
      inflightEdition = null;
    }
  })();

  return inflightEdition;
}

export function resetBuildEditionCacheForTests(): void {
  cachedEdition = null;
  inflightEdition = null;
}
