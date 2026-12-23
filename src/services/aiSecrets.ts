import { SETTINGS_KEYS } from "./settingsStore.ts";

export const AI_CONFIG_STORAGE_KEY = SETTINGS_KEYS.AI_CONFIG;

export function serializeKeys(keys: string[]): string {
  const clean = keys.map((k) => k.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length === 1) return clean[0] ?? "";
  return JSON.stringify(clean);
}

export function parseStoredKeys(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === "string")
          .map((k) => k.trim())
          .filter(Boolean);
      }
    } catch {
      // Fall through to single-key handling
    }
  }
  return [trimmed];
}

/**
 * One-time automatic migration: moves any legacy plaintext `apiKeys` from
 * browser settings storage into the native OS Keychain and immediately purges
 * the plaintext copies.
 */
export async function migrateLegacyKeysToKeychainWithDeps(deps: {
  storage?: Pick<Storage, "getItem" | "setItem">;
  writeKey: (provider: string, apiKey: string) => Promise<void>;
  inTauri: () => boolean;
}): Promise<boolean> {
  if (!deps.inTauri()) return false;
  if (!deps.storage) return false;

  try {
    const raw = deps.storage.getItem(AI_CONFIG_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.providers) return false;

    let migratedAny = false;
    let mutatedStorage = false;

    for (const [id, prov] of Object.entries<Record<string, unknown>>(parsed.providers as Record<string, Record<string, unknown>>)) {
      const apiKeys = prov?.apiKeys;
      if (prov && Array.isArray(apiKeys) && apiKeys.length > 0) {
        const serialized = serializeKeys(apiKeys.filter((k): k is string => typeof k === "string"));
        if (serialized) {
          await deps.writeKey(id, serialized);
          migratedAny = true;
        }
        delete prov.apiKeys;
        mutatedStorage = true;
      } else if (prov && "apiKeys" in prov) {
        delete prov.apiKeys;
        mutatedStorage = true;
      }
    }

    if (mutatedStorage) {
      deps.storage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(parsed));
    }
    return migratedAny;
  } catch (e) {
    console.warn("Legacy AI key migration failed:", e);
    return false;
  }
}
