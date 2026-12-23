import {
  type TopModelItem,
  ensureLegacyMigration,
  getProviderKeys,
  getStoredConfig,
} from "../aiConfigStore.ts";
import { PRESET_PROVIDERS } from "../aiPresets.ts";
import { invokeCommand } from "../ipc.ts";
import { logger } from "../logger.ts";
import { getErrorMessage, isTauri, safeFetchJson } from "../utils.ts";
import { buildProviderRequestExtras } from "./providerExtras.ts";
import type { TestProviderResult } from "./types.ts";

export type { TestProviderResult };

export interface PullModelsResult {
  success: boolean;
  providerId: string;
  topModels: TopModelItem[];
  allModels: string[];
  pulledCount?: number;
  message?: string;
  error?: string;
  source?: "live" | "preset";
}

export async function pullAIModels(data: {
  providerId: string;
  apiKey?: string;
  baseUrl?: string;
}): Promise<PullModelsResult> {
  if (!isTauri()) {
    try {
      const res = await fetch("/api/ai/models/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const response = await safeFetchJson<PullModelsResult>(res);
      if (response) return response;
    } catch (err: unknown) {
      logger.warn("ai", "model pull request failed", err);
    }
  }

  const preset = PRESET_PROVIDERS.find((p) => p.id === data.providerId);
  const storedCfg = getStoredConfig();
  const storedProv = storedCfg.providers[data.providerId];
  const baseUrl =
    data.baseUrl?.trim() ||
    storedProv?.baseUrl ||
    preset?.defaultBaseUrl ||
    "";

  if (isTauri() && baseUrl) {
    try {
      const extras = buildProviderRequestExtras(data.providerId, baseUrl, storedProv?.options);
      const res = await invokeCommand<{
        success: boolean;
        models: Array<{
          id: string;
          name?: string;
          description?: string;
          contextLength?: number;
        }>;
        error?: string;
      }>("ai_list_models", {
        req: {
          providerId: data.providerId,
          baseUrl,
          apiKey: data.apiKey?.trim() || null,
          ...(extras.providerHeaders ? { providerHeaders: extras.providerHeaders } : {}),
        },
      });
      if (res.success) {
        const liveIds = (res.models || []).map((m) => m.id).filter(Boolean);
        const mergedAll = [...liveIds];
        for (const presetId of preset?.models || []) {
          if (!mergedAll.includes(presetId)) {
            mergedAll.push(presetId);
          }
        }
        const topModels =
          preset?.topModels && preset.topModels.length > 0
            ? preset.topModels
            : (res.models || []).slice(0, 3).map((m, idx) => ({
                id: m.id,
                name: m.name || m.id.split("/").pop() || m.id,
                tag: idx === 0 ? "Recommended" : "Live",
                desc: m.description || m.id,
              }));
        return {
          success: true,
          providerId: data.providerId,
          topModels,
          allModels: mergedAll,
          pulledCount: liveIds.length,
          message:
            liveIds.length > 0
              ? `Fetched ${liveIds.length} live model${liveIds.length === 1 ? "" : "s"}`
              : "Connected, no models returned; showing preset models",
          source: "live",
        };
      }
      return {
        success: false,
        providerId: data.providerId,
        topModels: preset?.topModels || [],
        allModels: preset?.models || [],
        pulledCount: preset?.models.length || 0,
        error: res.error || "Failed to fetch live models",
        source: "preset",
      };
    } catch (err: unknown) {
      return {
        success: false,
        providerId: data.providerId,
        topModels: preset?.topModels || [],
        allModels: preset?.models || [],
        pulledCount: preset?.models.length || 0,
        error: getErrorMessage(err) || "Failed to fetch live models",
        source: "preset",
      };
    }
  }

  return {
    success: true,
    providerId: data.providerId,
    topModels: preset?.topModels || [],
    allModels: preset?.models || [],
    pulledCount: preset?.models.length || 0,
    source: "preset",
  };
}

export async function testAIProvider(data: {
  providerId: string;
  apiKey?: string;
  baseUrl?: string;
  selectedModel?: string;
}): Promise<TestProviderResult> {
  if (!isTauri()) {
    try {
      const res = await fetch("/api/ai/provider/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const response = await safeFetchJson<TestProviderResult>(res);
      if (response) return response;
    } catch (err: unknown) {
      logger.warn("ai", "provider test preview request failed", err);
    }
  }

  const preset = PRESET_PROVIDERS.find((p) => p.id === data.providerId);
  const storedCfg = getStoredConfig();
  const storedProv = storedCfg.providers[data.providerId];
  const baseUrl =
    data.baseUrl ||
    storedProv?.baseUrl ||
    preset?.defaultBaseUrl ||
    "http://localhost:11434/v1";
  const extras = buildProviderRequestExtras(data.providerId, baseUrl, storedProv?.options);

  // In desktop mode, route connection test through Rust AiEngine (enforces Air-Gapped policy & OS keychain)
  if (isTauri()) {
    try {
      return await invokeCommand<TestProviderResult>("ai_test_connection", {
        req: {
          providerId: data.providerId,
          baseUrl,
          apiKey: data.apiKey || null,
          ...(extras.providerHeaders ? { providerHeaders: extras.providerHeaders } : {}),
        },
      });
    } catch (err: unknown) {
      return {
        success: false,
        error: getErrorMessage(err),
      };
    }
  }

  // Direct client-side test (browser fallback)
  const start = performance.now();

  try {
    let key = data.apiKey;
    if (!key) {
      await ensureLegacyMigration();
      const stored = getStoredConfig();
      const keys = await getProviderKeys(data.providerId, stored);
      if (keys.length > 0) {
        key = keys[0];
      }
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (key) {
      headers["Authorization"] = `Bearer ${key}`;
    }
    if (extras.providerHeaders) {
      if (extras.providerHeaders.httpReferer) {
        headers["HTTP-Referer"] = extras.providerHeaders.httpReferer;
      }
      if (extras.providerHeaders.xTitle) {
        headers["X-Title"] = extras.providerHeaders.xTitle;
      }
    }

    const testUrl = baseUrl.endsWith("/v1") || baseUrl.includes("/v1/")
      ? `${baseUrl.replace(/\/+$/, "")}/models`
      : `${baseUrl.replace(/\/+$/, "")}/v1/models`;

    const res = await fetch(testUrl, {
      method: "GET",
      headers,
    });

    const latencyMs = Math.round(performance.now() - start);

    if (res.ok) {
      return {
        success: true,
        latencyMs,
        message: `Connected successfully (${latencyMs}ms)`,
      };
    } else {
      const text = await res.text();
      return {
        success: false,
        latencyMs,
        error: `HTTP ${res.status}: ${text.substring(0, 150)}`,
      };
    }
  } catch (err: unknown) {
    return {
      success: false,
      error: `Connection failed: ${getErrorMessage(err)}`,
    };
  }
}
