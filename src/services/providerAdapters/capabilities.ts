// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import {
  resolveAnthropicCapability,
  resolveGeminiCapability,
  resolveGroqCapability,
  resolveNvidiaCapability,
  resolveOpenAiCapability,
  resolveOpenRouterCapability,
} from "./capabilitiesCloud.ts";
import {
  resolveFallbackCapability,
  resolveOllamaCapability,
  resolveVllmCapability,
} from "./capabilitiesLocal.ts";
import {
  extractBillionParams,
  isAnthropicEndpoint,
  isGeminiEndpoint,
  isGroqEndpoint,
  isHybridThinkingModel,
  isNvidiaEndpoint,
  isOllamaEndpoint,
  isOpenAiEndpoint,
  isOpenRouterEndpoint,
  isVllmEndpoint,
  modelSupportsReasoningEffort,
  modelSupportsVision,
} from "./detection.ts";
import type { ModelCapabilityProfile } from "./types.ts";

/**
 * Returns the capability, dialect, and rate-limit profile for a provider/model/endpoint.
 */
export function getModelCapabilityProfile(
  providerId: string,
  model: string,
  baseUrl = ""
): ModelCapabilityProfile {
  const p = (providerId || "").trim().toLowerCase();
  const m = (model || "").trim().toLowerCase();
  const u = (baseUrl || "").trim().toLowerCase();
  const baseModel = m.includes("/") ? m.split("/").pop() || m : m;
  const ctx = {
    providerId: p,
    baseModel,
    paramsB: extractBillionParams(m),
    vision: modelSupportsVision(p, m),
    supportsReasoningEffort: modelSupportsReasoningEffort(p, u, baseModel),
    hybridThinking: isHybridThinkingModel(baseModel),
  };

  // OpenRouter unified OpenAI-compatible gateway (must precede model-prefix checks)
  if (isOpenRouterEndpoint(p, u)) return resolveOpenRouterCapability(ctx);
  if (isAnthropicEndpoint(p, u, baseModel)) return resolveAnthropicCapability(ctx);
  if (isOllamaEndpoint(p, u)) return resolveOllamaCapability(ctx);
  if (isGroqEndpoint(p, u)) return resolveGroqCapability(ctx);
  if (isGeminiEndpoint(p, u, baseModel)) return resolveGeminiCapability(ctx);
  if (isVllmEndpoint(p, u)) return resolveVllmCapability(ctx);
  if (isOpenAiEndpoint(p, u, baseModel)) return resolveOpenAiCapability(ctx);
  if (isNvidiaEndpoint(p, u)) return resolveNvidiaCapability(ctx);
  return resolveFallbackCapability(ctx, u);
}
