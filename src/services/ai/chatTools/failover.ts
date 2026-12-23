import {
  type LocalStoredConfig,
  type LocalStoredProvider,
  getProviderKeys,
} from "../../aiConfigStore.ts";
import { PRESET_PROVIDERS } from "../../aiPresets.ts";
import { pickFailoverCandidates } from "../../aiRetryHelper.ts";
import { isEndpointAllowedByPolicy, type useGovernancePolicy } from "../../policy.ts";
import { rankFailoverCandidates } from "../../providerAdapters/failover.ts";
import type { AgentToolMessage } from "../types.ts";

export async function collectEligibleFailoverBackups(params: {
  stored: LocalStoredConfig;
  failedProviderId: string;
  primaryProviderId: string;
  primaryModel: string;
  primaryBaseUrl: string;
  primaryError?: string | undefined;
  messages: AgentToolMessage[];
  maxTokens?: number | undefined;
  policy: ReturnType<ReturnType<typeof useGovernancePolicy>>;
}): Promise<LocalStoredProvider[]> {
  const hasKeyMap: Record<string, boolean> = {};
  for (const candidate of Object.values(params.stored.providers)) {
    const candKeys = await getProviderKeys(candidate.id, params.stored);
    hasKeyMap[candidate.id] = candKeys.length > 0;
  }

  const rawBackups = pickFailoverCandidates(
    params.stored.providers,
    params.failedProviderId,
    hasKeyMap,
    { primaryBaseUrl: params.primaryBaseUrl }
  ).filter((candidate) => {
    const preset = PRESET_PROVIDERS.find((p) => p.id === candidate.id);
    const url = candidate.baseUrl || preset?.defaultBaseUrl || "";
    return isEndpointAllowedByPolicy(url, params.policy);
  });

  const ranked = rankFailoverCandidates({
    candidates: rawBackups,
    primaryProviderId: params.primaryProviderId,
    primaryModel: params.primaryModel,
    primaryBaseUrl: params.primaryBaseUrl,
    ...(params.primaryError ? { primaryError: params.primaryError } : {}),
    messages: params.messages,
    maxTokens: params.maxTokens,
  });

  // If the current lead was already a sticky failover provider (different from the stored active primary),
  // prefer fresh untested backups before retrying the original primary that failed earlier in the run.
  if (params.primaryProviderId !== params.stored.activeProviderId) {
    const freshBackups = ranked.compatible.filter(
      (c) => c.id !== params.stored.activeProviderId
    );
    const deferredPrimary = ranked.compatible.filter(
      (c) => c.id === params.stored.activeProviderId
    );
    return [...freshBackups, ...deferredPrimary];
  }

  return ranked.compatible;
}
