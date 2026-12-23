import { invokeCommand } from "../ipc.ts";
import type { ModelCapabilityProfile } from "../providerAdapters/types.ts";
import { getModelCapabilityProfile } from "../providerAdapters/capabilities.ts";
import { isTauri } from "../utils.ts";
import type { AiThinkingMode } from "./types.ts";

export type { AiThinkingMode };

export interface ActiveModelProfileResolution {
  resolvedModel: string;
  capabilities: ModelCapabilityProfile;
  cached: boolean;
}

/**
 * Resolves the active model ID and capability profile from the backend cache
 * (for dynamic local runtimes like LM Studio `"local-model"`), falling back
 * gracefully to local capability inference outside Tauri or when unmocked.
 */
export async function resolveActiveModelProfile(
  providerId: string,
  baseUrl: string,
  selectedModel: string
): Promise<ActiveModelProfileResolution> {
  if (isTauri()) {
    try {
      const res = await invokeCommand<{
        resolvedModel?: string;
        capabilities?: Partial<ModelCapabilityProfile>;
        cached?: boolean;
      }>("ai_resolve_active_model_profile", {
        providerId,
        baseUrl,
        selectedModel,
      });
      const resolvedModel = (res?.resolvedModel || "").trim() || selectedModel;
      const baseProfile = getModelCapabilityProfile(providerId, resolvedModel, baseUrl);
      const capabilities: ModelCapabilityProfile = res?.capabilities
        ? { ...baseProfile, ...res.capabilities }
        : baseProfile;
      return {
        resolvedModel,
        capabilities,
        cached: Boolean(res?.cached),
      };
    } catch {
      // Fallback to local profile inference if command is unavailable or unmocked
    }
  }
  return {
    resolvedModel: selectedModel,
    capabilities: getModelCapabilityProfile(providerId, selectedModel, baseUrl),
    cached: false,
  };
}
