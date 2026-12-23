import { invokeCommand } from "./ipc.ts";
import { isTauri, safeFetchJson } from "./utils.ts";
import { logger } from "./logger.ts";
import { PRESET_PROVIDERS } from "./aiPresets.ts";
import type { ProviderLocality } from "./aiRetryHelper.ts";
import {
  AI_CONFIG_STORAGE_KEY,
  serializeKeys,
  parseStoredKeys,
  migrateLegacyKeysToKeychainWithDeps,
} from "./aiSecrets.ts";
import {
  getStringSetting,
  resolveStorageAdapter,
  setJsonSetting,
} from "./settingsStore.ts";

export interface TopModelItem {
  id: string;
  name: string;
  tag: string;
  desc: string;
}

export interface AIProviderPreset {
  id: string;
  name: string;
  tagline: string;
  description: string;
  keyUrl: string;
  keyPlaceholder: string;
  defaultBaseUrl: string;
  defaultModel: string;
  supportsModelSelection?: boolean;
  topModels: TopModelItem[];
  models: string[];
  requiresKey: boolean;
  protocol: "openai" | "anthropic";
  locality?: ProviderLocality;
}

export type OpenRouterProviderSort = "default" | "price" | "throughput" | "latency";
export type OpenRouterDataCollection = "default" | "allow" | "deny";

export interface AIProviderOptions {
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  siteUrl?: string | undefined;
  appName?: string | undefined;
  providerSort?: OpenRouterProviderSort | undefined;
  allowFallbacks?: boolean | undefined;
  dataCollection?: OpenRouterDataCollection | undefined;
  zdr?: boolean | undefined;
  providerOrder?: string[] | undefined;
  providerIgnore?: string[] | undefined;
  fallbackModels?: string[] | undefined;
}

export interface SavedAIProvider {
  id: string;
  name: string;
  maskedKey: string;
  maskedKeys?: string[];
  keyCount?: number;
  hasKey: boolean;
  baseUrl: string;
  selectedModel: string;
  enabled: boolean;
  requiresKey: boolean;
  options?: AIProviderOptions | undefined;
}

export interface AIConfigResponse {
  activeProviderId: string | null;
  providers: Record<string, SavedAIProvider>;
  presetProviders: AIProviderPreset[];
  autoFailover?: boolean;
}

export interface LocalStoredProvider {
  id: string;
  name: string;
  apiKeys?: string[];
  baseUrl: string;
  selectedModel: string;
  enabled: boolean;
  requiresKey: boolean;
  options?: AIProviderOptions | undefined;
}

export interface LocalStoredConfig {
  activeProviderId: string | null;
  autoFailover: boolean;
  providers: Record<string, LocalStoredProvider>;
}

function normalizeStringList(items: unknown): string[] | undefined {
  if (!Array.isArray(items)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeProviderOptions(raw: unknown): AIProviderOptions | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const out: AIProviderOptions = {};

  if (typeof rec.temperature === "number" && Number.isFinite(rec.temperature)) {
    out.temperature = Math.min(2, Math.max(0, Math.round(rec.temperature * 100) / 100));
  }
  if (typeof rec.maxTokens === "number" && Number.isFinite(rec.maxTokens) && rec.maxTokens > 0) {
    out.maxTokens = Math.min(128_000, Math.max(128, Math.round(rec.maxTokens)));
  }
  if (typeof rec.siteUrl === "string" && rec.siteUrl.trim()) {
    out.siteUrl = rec.siteUrl.trim();
  }
  if (typeof rec.appName === "string" && rec.appName.trim()) {
    out.appName = rec.appName.trim();
  }
  if (
    rec.providerSort === "price" ||
    rec.providerSort === "throughput" ||
    rec.providerSort === "latency"
  ) {
    out.providerSort = rec.providerSort;
  }
  if (rec.allowFallbacks === false) {
    out.allowFallbacks = false;
  }
  if (rec.dataCollection === "allow" || rec.dataCollection === "deny") {
    out.dataCollection = rec.dataCollection;
  }
  if (rec.zdr === true) {
    out.zdr = true;
  }
  const order = normalizeStringList(rec.providerOrder);
  if (order) out.providerOrder = order;
  const ignore = normalizeStringList(rec.providerIgnore);
  if (ignore) out.providerIgnore = ignore;
  const fallbacks = normalizeStringList(rec.fallbackModels);
  if (fallbacks) out.fallbackModels = fallbacks;

  return Object.keys(out).length > 0 ? out : undefined;
}

async function setApiKey(provider: string, apiKey: string): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("set_api_key", { provider, apiKey });
}

async function getApiKey(provider: string): Promise<string | null> {
  if (!isTauri()) return null;
  return await invokeCommand<string | null>("get_api_key", { provider });
}

async function deleteApiKey(provider: string): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("delete_api_key", { provider });
}

async function listConfiguredProviders(): Promise<string[]> {
  if (!isTauri()) return [];
  return await invokeCommand<string[]>("list_configured_providers");
}

function resolveSelectedModel(preset: AIProviderPreset | undefined, override?: string): string {
  if (preset?.supportsModelSelection === false) return preset.defaultModel;
  return override || preset?.defaultModel || "";
}

async function previewRequest<T>(
  path: string,
  body?: unknown,
  debugLabel?: string
): Promise<T | null> {
  if (isTauri()) return null;
  try {
    const res =
      body === undefined
        ? await fetch(path)
        : await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
    return await safeFetchJson<T>(res);
  } catch (err: unknown) {
    if (debugLabel) logger.debug("ai", debugLabel, err);
    return null;
  }
}

let migrationPromise: Promise<boolean> | null = null;

export async function migrateLegacyKeysToKeychain(
  deps?: {
    storage?: Pick<Storage, "getItem" | "setItem">;
    writeKey?: (provider: string, apiKey: string) => Promise<void>;
    inTauri?: () => boolean;
  }
): Promise<boolean> {
  const storage = deps?.storage ?? resolveStorageAdapter(undefined) ?? undefined;
  return migrateLegacyKeysToKeychainWithDeps({
    ...(storage ? { storage } : {}),
    writeKey: deps?.writeKey ?? setApiKey,
    inTauri: deps?.inTauri ?? isTauri,
  });
}

export async function ensureLegacyMigration(): Promise<void> {
  if (!isTauri()) return;
  if (!migrationPromise) {
    migrationPromise = migrateLegacyKeysToKeychain().catch(() => false);
  }
  await migrationPromise;
}

function maskKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "••••••••";
  return key.substring(0, 4) + "••••••••" + key.substring(key.length - 4);
}

export function getStoredConfig(): LocalStoredConfig {
  try {
    const raw = getStringSetting(AI_CONFIG_STORAGE_KEY, "");
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>;
        return {
          activeProviderId: typeof rec.activeProviderId === "string" ? rec.activeProviderId : null,
          autoFailover: rec.autoFailover !== false,
          providers:
            rec.providers && typeof rec.providers === "object" && !Array.isArray(rec.providers)
              ? (rec.providers as Record<string, LocalStoredProvider>)
              : {},
        };
      }
    }
  } catch (e) {
    logger.warn("ai", "Failed to read stored AI config", e);
  }

  return {
    activeProviderId: null,
    autoFailover: true,
    providers: {},
  };
}

export function saveStoredConfig(cfg: LocalStoredConfig): void {
  if (isTauri()) {
    const sanitizedProviders: Record<string, LocalStoredProvider> = {};
    for (const [id, p] of Object.entries(cfg.providers)) {
      const { apiKeys: _stripped, ...rest } = p;
      sanitizedProviders[id] = rest;
    }
    setJsonSetting(AI_CONFIG_STORAGE_KEY, {
      activeProviderId: cfg.activeProviderId,
      autoFailover: cfg.autoFailover,
      providers: sanitizedProviders,
    });
    return;
  }
  setJsonSetting(AI_CONFIG_STORAGE_KEY, cfg);
}

export async function getProviderKeys(
  providerId: string,
  stored: LocalStoredConfig
): Promise<string[]> {
  if (isTauri()) {
    try {
      const raw = await getApiKey(providerId);
      const parsed = parseStoredKeys(raw);
      if (parsed.length > 0) return parsed;
    } catch (e) {
      logger.warn("ai", `Failed to read keychain key for ${providerId}`, e);
    }
  }
  return stored.providers[providerId]?.apiKeys || [];
}

export async function buildConfigResponse(stored: LocalStoredConfig): Promise<AIConfigResponse> {
  const publicProviders: Record<string, SavedAIProvider> = {};
  const keychainProviders = isTauri()
    ? new Set(await listConfiguredProviders().catch(() => []))
    : new Set<string>();

  const providerIds = new Set([
    ...Object.keys(stored.providers),
    ...Array.from(keychainProviders),
  ]);

  for (const id of providerIds) {
    const p = stored.providers[id];
    const preset = PRESET_PROVIDERS.find((item) => item.id === id);
    const keys = await getProviderKeys(id, stored);
    const firstKey = keys[0] || "";
    const requiresKey = p?.requiresKey ?? preset?.requiresKey ?? true;
    const selectedModel = resolveSelectedModel(preset, p?.selectedModel);

    const normalizedOptions = normalizeProviderOptions(p?.options);
    publicProviders[id] = {
      id,
      name: p?.name || preset?.name || id,
      maskedKey: maskKey(firstKey),
      maskedKeys: keys.map(maskKey),
      keyCount: keys.length,
      hasKey: keys.length > 0 || !requiresKey,
      baseUrl: p?.baseUrl || preset?.defaultBaseUrl || "",
      selectedModel,
      enabled: p?.enabled ?? true,
      requiresKey,
      ...(normalizedOptions ? { options: normalizedOptions } : {}),
    };
  }

  return {
    activeProviderId: stored.activeProviderId,
    providers: publicProviders,
    presetProviders: PRESET_PROVIDERS,
    autoFailover: stored.autoFailover,
  };
}

export async function getAIConfig(): Promise<AIConfigResponse> {
  const preview = await previewRequest<AIConfigResponse>("/api/ai/config");
  if (preview && Array.isArray(preview.presetProviders) && preview.presetProviders.length > 0) {
    return preview;
  }

  await ensureLegacyMigration();
  const stored = getStoredConfig();
  return await buildConfigResponse(stored);
}

export async function saveAIProvider(data: {
  providerId: string;
  apiKey?: string;
  apiKeys?: string[];
  addKey?: string;
  removeKeyIndex?: number;
  baseUrl?: string;
  selectedModel?: string;
  enabled?: boolean;
  options?: AIProviderOptions | null;
  makeActive?: boolean;
}): Promise<{ success: boolean; activeProviderId: string; config: AIConfigResponse }> {
  const preview = await previewRequest<{
    success: boolean;
    activeProviderId: string;
    config: AIConfigResponse;
  }>("/api/ai/provider/save", data, "browser preview provider save unavailable");
  if (preview) return preview;

  await ensureLegacyMigration();
  const stored = getStoredConfig();
  const preset = PRESET_PROVIDERS.find((p) => p.id === data.providerId);
  const existingKeys = await getProviderKeys(data.providerId, stored);
  const current: LocalStoredProvider = stored.providers[data.providerId] || {
    id: data.providerId,
    name: preset?.name || data.providerId,
    apiKeys: [],
    baseUrl: data.baseUrl || preset?.defaultBaseUrl || "",
    selectedModel: resolveSelectedModel(preset, data.selectedModel),
    enabled: true,
    requiresKey: preset?.requiresKey ?? true,
  };
  const nextKeys = [...existingKeys];

  if (data.baseUrl) current.baseUrl = data.baseUrl;
  if (preset?.supportsModelSelection === false) {
    current.selectedModel = preset.defaultModel;
  } else if (data.selectedModel) {
    current.selectedModel = data.selectedModel;
  }
  if (typeof data.enabled === "boolean") {
    current.enabled = data.enabled;
  }
  if (data.options === null) {
    delete current.options;
  } else if (data.options !== undefined) {
    const normalizedOptions = normalizeProviderOptions(data.options);
    if (normalizedOptions) {
      current.options = normalizedOptions;
    } else {
      delete current.options;
    }
  }

  if (Array.isArray(data.apiKeys)) {
    nextKeys.splice(0, nextKeys.length, ...data.apiKeys.map((k) => k.trim()).filter(Boolean));
  }
  if (data.addKey && data.addKey.trim()) {
    const k = data.addKey.trim();
    if (!nextKeys.includes(k)) nextKeys.push(k);
  }
  if (data.apiKey && data.apiKey.trim()) {
    const k = data.apiKey.trim();
    if (!nextKeys.includes(k)) nextKeys.unshift(k);
  }
  if (data.removeKeyIndex !== undefined && data.removeKeyIndex >= 0) {
    nextKeys.splice(data.removeKeyIndex, 1);
  }

  if (isTauri()) {
    const serialized = serializeKeys(nextKeys);
    if (serialized) await setApiKey(data.providerId, serialized);
    else await deleteApiKey(data.providerId);
    delete current.apiKeys;
  } else {
    current.apiKeys = nextKeys;
  }

  stored.providers[data.providerId] = current;
  if (data.makeActive || !stored.activeProviderId) {
    stored.activeProviderId = data.providerId;
  }

  saveStoredConfig(stored);
  const config = await buildConfigResponse(stored);
  return {
    success: true,
    activeProviderId: stored.activeProviderId || data.providerId,
    config,
  };
}

export async function removeAIProviderKey(
  providerId: string,
  removeKeyIndex: number
): Promise<{ success: boolean; config: AIConfigResponse }> {
  return await saveAIProvider({ providerId, removeKeyIndex, makeActive: false });
}

export async function setActiveAIProvider(
  providerId: string
): Promise<{ success: boolean; activeProviderId: string }> {
  const preview = await previewRequest<{ success: boolean; activeProviderId: string }>(
    "/api/ai/provider/set-active",
    { providerId },
    "browser preview set-active unavailable"
  );
  if (preview) return preview;

  const stored = getStoredConfig();
  stored.activeProviderId = providerId;
  saveStoredConfig(stored);
  return { success: true, activeProviderId: providerId };
}

export async function deleteAIProvider(
  providerId: string
): Promise<{ success: boolean; config: AIConfigResponse }> {
  const preview = await previewRequest<{ success: boolean; config: AIConfigResponse }>(
    "/api/ai/provider/delete",
    { providerId },
    "browser preview provider delete unavailable"
  );
  if (preview) return preview;

  const stored = getStoredConfig();
  delete stored.providers[providerId];
  if (stored.activeProviderId === providerId) {
    const remaining = Object.keys(stored.providers);
    stored.activeProviderId = remaining[0] ?? null;
  }
  if (isTauri()) {
    await deleteApiKey(providerId).catch((err: unknown) => {
      logger.warn("ai", `Failed to delete keychain key for ${providerId}`, err);
    });
  }
  saveStoredConfig(stored);
  return { success: true, config: await buildConfigResponse(stored) };
}

export async function setAIAutoFailover(
  enabled: boolean
): Promise<{ success: boolean; autoFailover: boolean }> {
  const preview = await previewRequest<{ success: boolean; autoFailover: boolean }>(
    "/api/ai/settings/autofailover",
    { enabled },
    "browser preview auto-failover unavailable"
  );
  if (preview) return preview;

  const stored = getStoredConfig();
  stored.autoFailover = enabled;
  saveStoredConfig(stored);
  return { success: true, autoFailover: enabled };
}
