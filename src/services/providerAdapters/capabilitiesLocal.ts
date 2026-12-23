// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { makeProfile, type CapabilityResolverContext } from "./capabilitiesCloud.ts";
import { isLoopbackUrl } from "./detection.ts";
import type { ModelCapabilityProfile, ThinkingControlDialect } from "./types.ts";

export function resolveOllamaCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  const isLarge = ctx.paramsB !== null && ctx.paramsB > 14;
  const thinkingControlDialect: ThinkingControlDialect = ctx.hybridThinking
    ? "ollama_think_flag"
    : "none";
  return makeProfile({
    protocolFamily: "ollama",
    toolDialect: isLarge ? "ollama" : "none",
    maxTools: isLarge ? 16 : 0,
    schemaComplexity: "simple",
    supportsNativeTools: isLarge,
    supportsVision: ctx.vision,
    contextWindow: isLarge ? 32_768 : 16_384,
    maxOutputTokens: isLarge ? (ctx.paramsB! >= 70 ? 8192 : 4096) : 2048,
    smallModelMode: !isLarge,
    supportsThinkingToggle: ctx.hybridThinking,
    thinkingControlDialect,
  });
}

export function resolveVllmCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  const isUnresolvedLocalModel = ctx.providerId === "lmstudio" && ctx.baseModel === "local-model";
  const isSmall = (ctx.paramsB !== null && ctx.paramsB <= 14) || isUnresolvedLocalModel;
  const supportsThinkingToggle = ctx.hybridThinking || isUnresolvedLocalModel;
  const thinkingControlDialect: ThinkingControlDialect = supportsThinkingToggle
    ? "chat_template_enable_thinking"
    : "none";
  return makeProfile({
    toolDialect: "vllm",
    maxTools: isSmall ? 8 : 24,
    schemaComplexity: isSmall ? "simple" : "standard",
    supportsVision: ctx.vision,
    maxOutputTokens: isSmall ? 2048 : 4096,
    smallModelMode: isSmall,
    supportsThinkingToggle,
    thinkingControlDialect,
  });
}

export function resolveFallbackCapability(
  ctx: CapabilityResolverContext,
  baseUrl: string
): ModelCapabilityProfile {
  const isSmallFallback = ctx.paramsB !== null && ctx.paramsB <= 14;
  const fallbackHybrid = isLoopbackUrl(baseUrl) && ctx.hybridThinking;
  return makeProfile({
    maxTools: isSmallFallback ? 8 : 32,
    schemaComplexity: isSmallFallback ? "simple" : "standard",
    supportsVision: ctx.vision,
    maxOutputTokens: isSmallFallback ? 2048 : 4096,
    smallModelMode: isSmallFallback,
    supportsThinkingToggle: fallbackHybrid,
    thinkingControlDialect: fallbackHybrid ? "chat_template_enable_thinking" : "none",
  });
}
