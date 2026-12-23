// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai/types.ts";
import type { LocalStoredProvider } from "../aiConfigStore.ts";
import { PRESET_PROVIDERS } from "../aiPresets.ts";
import {
  canFailoverBetween,
  getProviderLocality,
  isRequestTooLargeError,
} from "../aiRetryHelper.ts";
import { canProviderAcceptTranscript } from "./budget.ts";
import { getModelCapabilityProfile } from "./capabilities.ts";
import { KNOWN_CLOUD_PRESET_IDS } from "./detection.ts";
import type { ModelCapabilityProfile, ProtocolFamily } from "./types.ts";

function capabilityRoutingScore(
  profile: ModelCapabilityProfile,
  primaryProtocolFamily?: ProtocolFamily,
  primaryError?: string
): number {
  let score = profile.supportsNativeTools ? 8 : 0;
  if (
    primaryProtocolFamily &&
    profile.protocolFamily === primaryProtocolFamily &&
    profile.supportsNativeTools
  ) {
    score += 3;
  }
  const tpmOrContextFailure = Boolean(primaryError && isRequestTooLargeError(primaryError));
  if (tpmOrContextFailure) {
    score +=
      profile.rateLimitProfile === "standard"
        ? 5
        : profile.rateLimitProfile === "free_standard"
          ? 3
          : -2;
  } else {
    score +=
      profile.rateLimitProfile === "standard"
        ? 2
        : profile.rateLimitProfile === "free_standard"
          ? 1
          : 0;
  }
  if (!profile.smallModelMode) score += 1;
  if (profile.contextWindow >= 128_000) score += tpmOrContextFailure ? 2 : 1;
  return score;
}

function resolveCandidateModelAndUrl(candidate: LocalStoredProvider): {
  model: string;
  baseUrl: string;
} {
  const preset = PRESET_PROVIDERS.find((p) => p.id === candidate.id);
  return {
    model: candidate.selectedModel || preset?.defaultModel || "",
    baseUrl: candidate.baseUrl || preset?.defaultBaseUrl || "",
  };
}

/**
 * Orders failover candidates by capability and error-aware headroom (stable on ties).
 */
export function sortProvidersByCapability(
  candidates: LocalStoredProvider[],
  primaryProtocolFamily?: ProtocolFamily,
  primaryError?: string
): LocalStoredProvider[] {
  return candidates
    .map((candidate, index) => {
      const { model, baseUrl } = resolveCandidateModelAndUrl(candidate);
      const profile = getModelCapabilityProfile(candidate.id, model, baseUrl);
      return {
        candidate,
        index,
        score: capabilityRoutingScore(profile, primaryProtocolFamily, primaryError),
      };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.candidate);
}

export interface RankedFailoverResult {
  compatible: LocalStoredProvider[];
  skipped: Array<{ providerId: string; reason: string }>;
}

/**
 * Filters out cross-locality providers (cloud <-> local isolation) and providers
 * that cannot accept the active transcript (e.g., mid-run tool history on text-only
 * models, missing vision, or context overflow), then ranks compatible backups by
 * capability, rate-limit headroom, and same-protocol-family preference.
 */
export function rankFailoverCandidates(params: {
  candidates: LocalStoredProvider[];
  primaryProviderId: string;
  primaryModel: string;
  primaryBaseUrl?: string | undefined;
  primaryError?: string | undefined;
  messages: AgentToolMessage[];
  maxTokens?: number | undefined;
}): RankedFailoverResult {
  const primaryPreset = PRESET_PROVIDERS.find((p) => p.id === params.primaryProviderId);
  const resolvedPrimaryBaseUrl =
    params.primaryBaseUrl || primaryPreset?.defaultBaseUrl || "";
  const primaryLocality = getProviderLocality(
    params.primaryProviderId,
    resolvedPrimaryBaseUrl
  );
  const primaryCaps = getModelCapabilityProfile(
    params.primaryProviderId,
    params.primaryModel,
    resolvedPrimaryBaseUrl
  );
  const compatible: LocalStoredProvider[] = [];
  const skipped: Array<{ providerId: string; reason: string }> = [];

  for (const candidate of params.candidates) {
    const { model, baseUrl } = resolveCandidateModelAndUrl(candidate);
    const candidateLocality = getProviderLocality(candidate.id, baseUrl);
    if (
      !canFailoverBetween(
        { id: params.primaryProviderId, baseUrl: resolvedPrimaryBaseUrl },
        { id: candidate.id, baseUrl }
      )
    ) {
      skipped.push({
        providerId: candidate.id,
        reason:
          primaryLocality === "cloud"
            ? `Locality isolation: cloud primary cannot fail over to ${candidateLocality} provider.`
            : `Locality isolation: local primary cannot fail over to ${candidateLocality} provider.`,
      });
      continue;
    }
    const caps = getModelCapabilityProfile(candidate.id, model, baseUrl);
    const check = canProviderAcceptTranscript(caps, params.messages, params.maxTokens);
    if (!check.compatible) {
      skipped.push({ providerId: candidate.id, reason: check.reason });
      continue;
    }
    compatible.push(candidate);
  }

  return {
    compatible: sortProvidersByCapability(
      compatible,
      primaryCaps.protocolFamily,
      params.primaryError
    ),
    skipped,
  };
}

export function isKnownCloudPreset(
  candidate: Pick<LocalStoredProvider, "id" | "baseUrl">
): boolean {
  const id = candidate.id.trim().toLowerCase();
  if (!KNOWN_CLOUD_PRESET_IDS.has(id)) {
    return false;
  }
  const preset = PRESET_PROVIDERS.find((p) => p.id === id);
  if (!preset) return false;
  const candidateUrl = (candidate.baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  const presetUrl = preset.defaultBaseUrl.trim().replace(/\/+$/, "").toLowerCase();
  return !candidateUrl || candidateUrl === presetUrl;
}

export function isUnknownOrLocalBackup(
  candidate: Pick<LocalStoredProvider, "id" | "baseUrl">
): boolean {
  return !isKnownCloudPreset(candidate);
}
