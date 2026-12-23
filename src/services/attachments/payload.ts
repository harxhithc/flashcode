// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiChatImage, AiChatPayloadMessage } from "../ai/types.ts";
import { ATTACHMENT_LIMITS } from "./limits.ts";

export function stripDataUriPrefix(dataUri: string): string {
  const idx = dataUri.indexOf(";base64,");
  return idx >= 0 ? dataUri.slice(idx + ";base64,".length) : dataUri;
}

/** Approximate encoded byte size of a base64 image payload. */
export function imagePayloadBytes(image: AiChatImage): number {
  return stripDataUriPrefix(image.dataUri).length;
}

/**
 * Enforces the aggregate image budget for a turn. Images are accepted in
 * order until either the count or the total base64 byte budget is exhausted;
 * everything beyond that is returned as `dropped` so the UI can warn instead
 * of letting the provider answer with HTTP 413.
 */
export function enforceImagePayloadBudget(
  images: AiChatImage[],
  maxBytes = ATTACHMENT_LIMITS.maxAggregateImageBytes,
  maxImages = ATTACHMENT_LIMITS.maxImages
): { images: AiChatImage[]; dropped: AiChatImage[]; totalBytes: number } {
  const accepted: AiChatImage[] = [];
  const dropped: AiChatImage[] = [];
  let totalBytes = 0;
  for (const image of images) {
    const bytes = imagePayloadBytes(image);
    if (accepted.length >= maxImages || totalBytes + bytes > maxBytes) {
      dropped.push(image);
      continue;
    }
    accepted.push(image);
    totalBytes += bytes;
  }
  return { images: accepted, dropped, totalBytes };
}

export function formatDirectProviderPayload(
  providerId: string,
  baseUrl: string,
  model: string,
  messages: AiChatPayloadMessage[],
  temperature = 0.3,
  maxTokens = 1500,
  extra?: {
    fallbackModels?: string[];
    openrouterProvider?: Record<string, unknown>;
    thinkingMode?: "off" | "low" | "medium" | "high" | "auto";
  }
): { url: string; body: Record<string, unknown>; isAnthropic: boolean; isOllama: boolean } {
  const lowerProvider = providerId.toLowerCase();
  const lowerUrl = baseUrl.toLowerCase();
  const lowerModel = model.trim().toLowerCase();
  const baseModel = lowerModel.includes("/") ? lowerModel.split("/").pop() || lowerModel : lowerModel;
  const trimmedUrl = baseUrl.trim().replace(/\/+$/, "");
  const isOpenRouter = lowerProvider === "openrouter" || lowerUrl.includes("openrouter.ai");
  const isAnthropic =
    !isOpenRouter && (lowerProvider === "anthropic" || lowerUrl.includes("anthropic.com"));
  const hasImages = messages.some((m) => (m.images?.length ?? 0) > 0);
  const isOllama = hasImages && (lowerProvider === "ollama" || lowerUrl.includes("11434"));
  const thinkingMode = extra?.thinkingMode;
  const wantsOff = thinkingMode === "off";
  const activeEffort =
    thinkingMode === "low" || thinkingMode === "medium" || thinkingMode === "high"
      ? thinkingMode
      : undefined;

  if (isAnthropic) {
    const sys = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const nonSys = messages
      .filter((m) => m.role !== "system")
      .map((m) => {
        if (!m.images || m.images.length === 0) {
          return { role: m.role, content: m.content };
        }
        return {
          role: m.role,
          content: [
            { type: "text", text: m.content },
            ...m.images.map((img) => ({
              type: "image",
              source: {
                type: "base64",
                media_type: img.mimeType,
                data: stripDataUriPrefix(img.dataUri),
              },
            })),
          ],
        };
      });
    const url = trimmedUrl.endsWith("/v1")
      ? `${trimmedUrl}/messages`
      : `${trimmedUrl}/v1/messages`;
    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens,
      temperature,
      system: sys,
      messages: nonSys,
    };
    const supportsAnthropicThinking =
      baseModel.startsWith("claude-3-7") ||
      baseModel.startsWith("claude-sonnet-4") ||
      baseModel.startsWith("claude-opus-4") ||
      baseModel.startsWith("claude-haiku-4");
    if (activeEffort && supportsAnthropicThinking && maxTokens > 1024) {
      const desired = activeEffort === "low" ? 1024 : activeEffort === "medium" ? 4096 : 8192;
      const budgetTokens = Math.max(1024, Math.min(desired, maxTokens - 256));
      if (budgetTokens < maxTokens) {
        body.thinking = { type: "enabled", budget_tokens: budgetTokens };
        body.temperature = 1;
      }
    }
    return {
      url,
      isAnthropic: true,
      isOllama: false,
      body,
    };
  }

  if (isOllama) {
    const ollamaMsgs = messages.map((m) => {
      if (!m.images || m.images.length === 0) {
        return { role: m.role, content: m.content };
      }
      return {
        role: m.role,
        content: m.content,
        images: m.images.map((img) => stripDataUriPrefix(img.dataUri)),
      };
    });
    const root = trimmedUrl.endsWith("/v1") ? trimmedUrl.slice(0, -3) : trimmedUrl;
    const body: Record<string, unknown> = {
      model,
      messages: ollamaMsgs,
      stream: false,
      options: { temperature, num_predict: maxTokens },
    };
    if (wantsOff) body.think = false;
    else if (activeEffort) body.think = true;
    return {
      url: `${root}/api/chat`,
      isAnthropic: false,
      isOllama: true,
      body,
    };
  }

  const openAiMsgs = messages.map((m) => {
    if (!m.images || m.images.length === 0) {
      return { role: m.role, content: m.content };
    }
    return {
      role: m.role,
      content: [
        { type: "text", text: m.content },
        ...m.images.map((img) => ({
          type: "image_url",
          image_url: { url: img.dataUri },
        })),
      ],
    };
  });
  const url =
    trimmedUrl.endsWith("/v1") || trimmedUrl.includes("/v1/")
      ? `${trimmedUrl}/chat/completions`
      : `${trimmedUrl}/v1/chat/completions`;
  const isOpenAiReasoning =
    !isOpenRouter &&
    (lowerProvider === "openai" || lowerUrl.includes("api.openai.com")) &&
    (baseModel.startsWith("o1") ||
      baseModel.startsWith("o3") ||
      baseModel.startsWith("o4") ||
      baseModel.startsWith("gpt-5"));
  const body: Record<string, unknown> = isOpenAiReasoning
    ? { model, messages: openAiMsgs, max_completion_tokens: maxTokens }
    : { model, messages: openAiMsgs, temperature, max_tokens: maxTokens };

  if (lowerProvider === "ollama" || lowerUrl.includes("11434")) {
    if (wantsOff) body.reasoning_effort = baseModel.startsWith("gpt-oss-") ? "low" : "none";
    else if (activeEffort) body.reasoning_effort = activeEffort;
  } else if (isOpenRouter) {
    if (wantsOff) {
      body.reasoning = { enabled: false, exclude: true };
    } else if (activeEffort) {
      body.reasoning = { enabled: true, effort: activeEffort };
    }
    if (extra?.fallbackModels?.length) {
      const modelsList = [model.trim()];
      for (const fb of extra.fallbackModels) {
        const clean = fb.trim();
        if (clean && !modelsList.includes(clean)) modelsList.push(clean);
      }
      if (modelsList.length > 1) {
        body.models = modelsList;
      }
    }
    if (extra?.openrouterProvider && Object.keys(extra.openrouterProvider).length > 0) {
      body.provider = extra.openrouterProvider;
    }
  } else if (lowerProvider === "groq" || lowerUrl.includes("api.groq.com")) {
    if (baseModel.startsWith("gpt-oss-")) {
      if (wantsOff) {
        body.reasoning_effort = "low";
        body.include_reasoning = false;
      } else if (activeEffort) {
        body.reasoning_effort = activeEffort;
        body.include_reasoning = true;
      }
    } else if (baseModel.startsWith("deepseek-r1")) {
      if (wantsOff) body.reasoning_format = "hidden";
      else if (activeEffort) body.reasoning_format = "parsed";
    } else if (baseModel.startsWith("qwen3") || baseModel.startsWith("qwq")) {
      if (wantsOff) body.reasoning_effort = "none";
      else if (activeEffort) {
        body.reasoning_effort = baseModel.startsWith("qwen3.8") ? activeEffort : "default";
      }
    }
  } else if (
    lowerProvider === "gemini" ||
    lowerUrl.includes("generativelanguage.googleapis.com") ||
    baseModel.startsWith("gemini-")
  ) {
    if (wantsOff) {
      body.reasoning_effort = baseModel.startsWith("gemini-2.5-flash")
        ? "none"
        : baseModel.startsWith("gemini-3-flash") || baseModel.startsWith("gemini-3.1-flash-lite")
          ? "minimal"
          : "low";
    } else if (activeEffort) {
      body.reasoning_effort = activeEffort;
    }
  } else if (
    lowerProvider === "lmstudio" ||
    lowerProvider === "vllm" ||
    lowerProvider === "nvidia" ||
    lowerUrl.includes("nvidia.com") ||
    lowerUrl.includes(":1234") ||
    lowerUrl.includes(":8000") ||
    lowerUrl.includes(":8001")
  ) {
    if (wantsOff) {
      body.chat_template_kwargs = { enable_thinking: false };
      body.reasoning_effort = baseModel.startsWith("gpt-oss-") ? "low" : "none";
      if (baseModel.startsWith("gpt-oss-")) body.include_reasoning = false;
    } else if (activeEffort) {
      body.chat_template_kwargs = { enable_thinking: true };
      body.reasoning_effort = activeEffort;
    }
  } else if (isOpenAiReasoning) {
    if (wantsOff) {
      body.reasoning_effort =
        baseModel.startsWith("gpt-5.1") ||
        baseModel.startsWith("gpt-5.2") ||
        baseModel.startsWith("gpt-5.4")
          ? "none"
          : baseModel.startsWith("gpt-5")
            ? "minimal"
            : "low";
    } else if (activeEffort) {
      body.reasoning_effort = activeEffort;
    }
  }

  return {
    url,
    isAnthropic: false,
    isOllama: false,
    body,
  };
}
