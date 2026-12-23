// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { PRESET_PROVIDERS } from "../aiPresets.ts";
import { extractPolicyHost, isLoopbackHost } from "../policyHelpers.ts";

export const KNOWN_CLOUD_PRESET_IDS: ReadonlySet<string> = new Set([
  ...PRESET_PROVIDERS.filter((p) => p.locality === "cloud").map((p) => p.id.toLowerCase()),
  "anthropic",
]);

const VISION_PATTERNS = [
  "vision",
  "-vl",
  "vl-",
  "pixtral",
  "llava",
  "bakllava",
  "moondream",
  "minicpm-v",
  "gpt-4o",
  "gpt-4-turbo",
  "gpt-4.1",
  "gpt-4.5",
  "o1",
  "o3",
  "o4",
  "gemini-1.5",
  "gemini-2",
  "gemini-3",
  "claude-3",
  "claude-sonnet-4",
  "claude-opus-4",
  "claude-haiku-4",
  "llama-4",
  "gemma-3",
  "gemma3",
  "qwen2.5-vl",
  "qwen3.5",
  "qwen3-vl",
  "qwen3.5-vl",
] as const;

const HYBRID_THINKING_PATTERNS = [
  "qwen3.5",
  "qwen3",
  "qwq",
  "deepseek-r1",
  "deepseek-reasoner",
  "deepseek-v4",
  "gpt-oss",
  "glm-4.5",
  "glm-z1",
  "kimi-k2-thinking",
  "gemini-2.5",
  "gemini-3",
  "gemini-4",
  "nemotron-3",
  "nemotron-super",
  "nemotron-ultra",
] as const;

/**
 * Returns true when the given model belongs to a hybrid thinking / reasoning
 * family whose CoT reasoning can be toggled or bounded per request.
 */
export function isHybridThinkingModel(baseModel: string): boolean {
  const raw = (baseModel || "").trim().toLowerCase();
  if (!raw) return false;
  const normalized = raw.includes("/") ? raw.split("/").pop() || raw : raw;
  if (HYBRID_THINKING_PATTERNS.some((pat) => normalized.includes(pat))) {
    return true;
  }
  return /^(?:o1|o3|o4|gpt-5)(?:$|[-_.:])/.test(normalized);
}

export function extractBillionParams(model: string): number | null {
  const match = model.match(/(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?:$|[:\-_/])/i);
  if (!match || !match[1]) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function modelSupportsVision(providerId: string, model: string): boolean {
  const p = providerId.trim().toLowerCase();
  const m = model.trim().toLowerCase();
  if (!m) return false;
  if ((p === "anthropic" || p === "claude") && m.startsWith("claude-")) return true;
  if (p === "gemini" && m.startsWith("gemini-")) return true;
  if (p === "openrouter") {
    const base = (m.includes("/") ? m.split("/").pop() || m : m).split(":")[0] || m;
    if (base.startsWith("claude-") || base.startsWith("gemini-")) return true;
  }
  return VISION_PATTERNS.some((pat) => m.includes(pat));
}

export function isOpenRouterEndpoint(providerId: string, baseUrl = ""): boolean {
  const p = providerId.trim().toLowerCase();
  const u = baseUrl.trim().toLowerCase();
  return p === "openrouter" || u.includes("openrouter.ai");
}

export function isAnthropicEndpoint(
  providerId: string,
  baseUrl = "",
  baseModel = ""
): boolean {
  return (
    providerId === "claude" ||
    providerId === "anthropic" ||
    baseUrl.includes("anthropic.com") ||
    baseModel.startsWith("claude-")
  );
}

export function isOllamaEndpoint(providerId: string, baseUrl = ""): boolean {
  return providerId === "ollama" || providerId === "local" || baseUrl.includes("11434");
}

export function isGroqEndpoint(providerId: string, baseUrl = ""): boolean {
  return providerId === "groq" || baseUrl.includes("api.groq.com");
}

export function isGeminiEndpoint(
  providerId: string,
  baseUrl = "",
  baseModel = ""
): boolean {
  return (
    providerId === "gemini" ||
    baseUrl.includes("generativelanguage.googleapis.com") ||
    baseModel.startsWith("gemini-")
  );
}

export function isOpenAiEndpoint(
  providerId: string,
  baseUrl = "",
  baseModel = ""
): boolean {
  return (
    providerId === "openai" ||
    baseUrl.includes("api.openai.com") ||
    baseModel.startsWith("gpt-4o") ||
    baseModel.startsWith("gpt-4.1") ||
    baseModel.startsWith("gpt-5") ||
    baseModel.startsWith("o3") ||
    baseModel.startsWith("o4") ||
    baseModel.startsWith("o1")
  );
}

export function isNvidiaEndpoint(providerId: string, baseUrl = ""): boolean {
  return providerId === "nvidia" || baseUrl.includes("nvidia.com");
}

export function isVllmEndpoint(providerId: string, baseUrl = ""): boolean {
  const p = providerId.trim().toLowerCase();
  const u = baseUrl.trim().toLowerCase();
  return (
    p === "vllm" ||
    p === "lmstudio" ||
    u.includes("vllm") ||
    u.includes(":8000") ||
    u.includes(":8001") ||
    u.includes(":1234")
  );
}

export function isLoopbackUrl(baseUrl: string): boolean {
  return isLoopbackHost(extractPolicyHost(baseUrl) ?? "");
}

export function modelSupportsReasoningEffort(
  providerId: string,
  baseUrl: string,
  baseModel: string
): boolean {
  const p = providerId.trim().toLowerCase();
  const u = baseUrl.trim().toLowerCase();
  if (isOpenRouterEndpoint(p, u)) {
    const cleanBase = baseModel.split(":")[0] || baseModel;
    return (
      isHybridThinkingModel(cleanBase) ||
      cleanBase.startsWith("claude-3-7") ||
      cleanBase.startsWith("claude-sonnet-4") ||
      cleanBase.startsWith("claude-opus-4") ||
      cleanBase.startsWith("claude-haiku-4")
    );
  }
  if (isGroqEndpoint(p, u)) {
    return (
      baseModel.startsWith("gpt-oss-") ||
      baseModel.startsWith("qwen3") ||
      baseModel.startsWith("qwq") ||
      baseModel.startsWith("deepseek-r1")
    );
  }
  if (isGeminiEndpoint(p, u, baseModel)) {
    return (
      baseModel.startsWith("gemini-2.5") ||
      baseModel.startsWith("gemini-3") ||
      baseModel.startsWith("gemini-4")
    );
  }
  if (p === "openai" || u.includes("api.openai.com")) {
    return /^(?:o1|o3|o4|gpt-5)/.test(baseModel);
  }
  return false;
}
