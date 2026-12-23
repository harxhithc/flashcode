// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { ModelCapabilityProfile, ThinkingControlDialect } from "./types.ts";

export interface CapabilityResolverContext {
  providerId: string;
  baseModel: string;
  paramsB: number | null;
  vision: boolean;
  supportsReasoningEffort: boolean;
  hybridThinking: boolean;
}

export function makeProfile(
  overrides: Partial<ModelCapabilityProfile>
): ModelCapabilityProfile {
  return {
    protocolFamily: "openai",
    toolDialect: "openai",
    requiresToolResultName: false,
    maxTools: 32,
    schemaComplexity: "standard",
    supportsNativeTools: true,
    supportsVision: false,
    contextWindow: 32_768,
    maxOutputTokens: 4096,
    smallModelMode: false,
    supportsReasoningEffort: false,
    supportsThinkingToggle: false,
    thinkingControlDialect: "none",
    rateLimitProfile: "standard",
    ...overrides,
  };
}

export function resolveOpenRouterCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  const cleanBase = ctx.baseModel.split(":")[0] || ctx.baseModel;
  const isSmall = ctx.paramsB !== null && ctx.paramsB <= 14;
  const contextWindow =
    cleanBase.startsWith("gemini-") || cleanBase.startsWith("gpt-4.1")
      ? 1_000_000
      : cleanBase.startsWith("claude-") ||
          cleanBase.startsWith("o1") ||
          cleanBase.startsWith("o3") ||
          cleanBase.startsWith("o4")
        ? 200_000
        : 128_000;
  const maxOutputTokens = isSmall
    ? 2048
    : cleanBase.startsWith("claude-") ||
        cleanBase.startsWith("gemini-") ||
        cleanBase.startsWith("gpt-4") ||
        cleanBase.startsWith("o1") ||
        cleanBase.startsWith("o3") ||
        cleanBase.startsWith("o4") ||
        cleanBase.startsWith("deepseek-")
      ? 8192
      : 4096;
  return makeProfile({
    maxTools: isSmall ? 8 : 64,
    schemaComplexity: isSmall ? "simple" : "standard",
    supportsVision: ctx.vision || cleanBase.startsWith("claude-") || cleanBase.startsWith("gemini-"),
    contextWindow,
    maxOutputTokens,
    smallModelMode: isSmall,
    supportsReasoningEffort: ctx.supportsReasoningEffort,
    supportsThinkingToggle: ctx.supportsReasoningEffort,
    thinkingControlDialect: ctx.supportsReasoningEffort ? "openai_reasoning_effort" : "none",
  });
}

export function resolveAnthropicCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  const supportsAnthropicThinking =
    ctx.baseModel.startsWith("claude-3-7") ||
    ctx.baseModel.startsWith("claude-sonnet-4") ||
    ctx.baseModel.startsWith("claude-opus-4") ||
    ctx.baseModel.startsWith("claude-haiku-4");
  return makeProfile({
    protocolFamily: "anthropic",
    toolDialect: "anthropic",
    maxTools: 64,
    schemaComplexity: "full",
    supportsVision: true,
    contextWindow: 200_000,
    maxOutputTokens: 8192,
    supportsThinkingToggle: supportsAnthropicThinking,
    thinkingControlDialect: supportsAnthropicThinking ? "anthropic_thinking" : "none",
  });
}

export function resolveGroqCapability(ctx: CapabilityResolverContext): ModelCapabilityProfile {
  const { baseModel, paramsB, vision, supportsReasoningEffort } = ctx;
  const base = {
    requiresToolResultName: true,
    supportsVision: vision,
    rateLimitProfile: "free_fast" as const,
  };
  if (baseModel.startsWith("llama-3.1-8b")) {
    return makeProfile({
      ...base,
      maxTools: 8,
      contextWindow: 131_072,
      maxOutputTokens: 2048,
      smallModelMode: true,
    });
  }
  if (baseModel.startsWith("llama-3.3-70b")) {
    return makeProfile({ ...base, contextWindow: 131_072, maxOutputTokens: 8192 });
  }
  if (baseModel.startsWith("gpt-oss-")) {
    return makeProfile({
      ...base,
      toolDialect: "groq_harmony",
      contextWindow: 131_072,
      maxOutputTokens: baseModel.includes("120b") ? 8192 : 4096,
      supportsReasoningEffort: true,
      supportsThinkingToggle: true,
      thinkingControlDialect: "openai_reasoning_effort",
    });
  }
  const isSmall = paramsB !== null && paramsB <= 14;
  return makeProfile({
    ...base,
    maxTools: isSmall ? 8 : 32,
    contextWindow: baseModel.startsWith("qwen") ? 131_072 : 32_768,
    maxOutputTokens: isSmall ? 2048 : 4096,
    smallModelMode: isSmall,
    supportsReasoningEffort,
    supportsThinkingToggle: supportsReasoningEffort,
    thinkingControlDialect: supportsReasoningEffort ? "openai_reasoning_effort" : "none",
  });
}

export function resolveGeminiCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  return makeProfile({
    toolDialect: "gemini_openai",
    requiresToolResultName: true,
    maxTools: 64,
    supportsVision: true,
    contextWindow: 1_000_000,
    maxOutputTokens: 8192,
    supportsReasoningEffort: ctx.supportsReasoningEffort,
    supportsThinkingToggle: ctx.supportsReasoningEffort,
    thinkingControlDialect: ctx.supportsReasoningEffort ? "openai_reasoning_effort" : "none",
    rateLimitProfile: "free_standard",
  });
}

export function resolveOpenAiCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  const { baseModel, vision, supportsReasoningEffort } = ctx;
  const contextWindow = baseModel.startsWith("gpt-4.1")
    ? 1_000_000
    : /^(?:o1|o3|o4|gpt-5)/.test(baseModel)
      ? 200_000
      : 128_000;
  return makeProfile({
    maxTools: 128,
    schemaComplexity: "full",
    supportsVision:
      vision ||
      baseModel.startsWith("gpt-4o") ||
      baseModel.startsWith("gpt-4.1") ||
      baseModel.startsWith("gpt-5"),
    contextWindow,
    maxOutputTokens: 8192,
    supportsReasoningEffort,
    supportsThinkingToggle: supportsReasoningEffort,
    thinkingControlDialect: supportsReasoningEffort ? "openai_reasoning_effort" : "none",
  });
}

export function resolveNvidiaCapability(
  ctx: CapabilityResolverContext
): ModelCapabilityProfile {
  const isSmall = ctx.paramsB !== null && ctx.paramsB <= 14;
  const thinkingControlDialect: ThinkingControlDialect = ctx.hybridThinking
    ? "chat_template_enable_thinking"
    : "none";
  return makeProfile({
    maxTools: isSmall ? 8 : 32,
    supportsVision: ctx.vision,
    maxOutputTokens: isSmall ? 2048 : 4096,
    smallModelMode: isSmall,
    supportsThinkingToggle: ctx.hybridThinking,
    thinkingControlDialect,
  });
}
