// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai/types.ts";
import type { LocalStoredProvider } from "../aiConfigStore.ts";
import { PRESET_PROVIDERS } from "../aiPresets.ts";
import { canProviderAcceptTranscript } from "./budget.ts";
import { getModelCapabilityProfile } from "./capabilities.ts";

export interface SwitchTargetModel {
  id: string;
  name: string;
}

export interface CompatibleSwitchTarget {
  id: string;
  name: string;
  baseUrl: string;
  selectedModel: string;
  /** Model to use when the user picks this provider without a specific model. */
  defaultModel: string;
  /** Only tool-capable models that can accept the active run transcript. */
  models: SwitchTargetModel[];
}

/**
 * Builds the Switch provider/model menu for an in-flight run. Providers are
 * included only when they expose at least one tool-capable model that can accept
 * the active transcript; per-provider model chips are filtered the same way.
 */
export function selectCompatibleSwitchTargets(params: {
  providers: Array<
    Pick<LocalStoredProvider, "id" | "name" | "baseUrl" | "selectedModel"> & {
      enabled?: boolean;
    }
  >;
  messages: AgentToolMessage[];
  candidateModelsByProvider?: Record<
    string,
    Array<{ id: string; name?: string | undefined }>
  >;
  maxTokens?: number | undefined;
}): CompatibleSwitchTarget[] {
  const targets: CompatibleSwitchTarget[] = [];

  for (const provider of params.providers) {
    if (provider.enabled === false) continue;
    const preset = PRESET_PROVIDERS.find((p) => p.id === provider.id);
    const baseUrl = provider.baseUrl || preset?.defaultBaseUrl || "";
    const preferredModelId = provider.selectedModel || preset?.defaultModel || "";
    const candidates = [
      ...(preferredModelId ? [{ id: preferredModelId, name: preferredModelId }] : []),
      ...(params.candidateModelsByProvider?.[provider.id] ?? []),
    ];

    const seen = new Set<string>();
    const models: SwitchTargetModel[] = [];
    for (const candidate of candidates) {
      const id = (candidate.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const capability = getModelCapabilityProfile(provider.id, id, baseUrl);
      if (!capability.supportsNativeTools || capability.maxTools <= 0) continue;
      const compat = canProviderAcceptTranscript(
        capability,
        params.messages,
        params.maxTokens
      );
      if (!compat.compatible) continue;
      models.push({ id, name: (candidate.name || "").trim() || id });
    }

    if (models.length === 0) continue;
    const defaultModel = models.some((model) => model.id === preferredModelId)
      ? preferredModelId
      : models[0]!.id;
    targets.push({
      id: provider.id,
      name: provider.name,
      baseUrl,
      selectedModel: preferredModelId,
      defaultModel,
      models,
    });
  }

  return targets;
}
