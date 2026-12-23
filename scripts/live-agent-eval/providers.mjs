// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { TOOL_DEFINITIONS } from "./tools.mjs";

export const PROVIDER_CONFIG = {
  groq: {
    envKey: "GROQ_API_KEY",
    defaultModel: "openai/gpt-oss-120b",
    url: "https://api.groq.com/openai/v1/chat/completions",
    protocol: "openai",
  },
  gemini: {
    envKey: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-flash",
    protocol: "gemini",
  },
  claude: {
    envKey: "ANTHROPIC_API_KEY",
    defaultModel: "claude-3-7-sonnet-latest",
    url: "https://api.anthropic.com/v1/messages",
    protocol: "claude",
  },
  openai: {
    envKey: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
    url: "https://api.openai.com/v1/chat/completions",
    protocol: "openai",
  },
};

/** Approximate USD per 1M tokens for cost reporting. */
const PRICING_PER_1M = {
  groq: { input: 0.15, cached: 0.075, output: 0.6 },
  gemini: { input: 0.15, cached: 0.0375, output: 0.6 },
  claude: { input: 3.0, cached: 0.3, output: 15.0 },
  openai: { input: 0.15, cached: 0.075, output: 0.6 },
  "gpt-4o": { input: 2.5, cached: 1.25, output: 10.0 },
  "gpt-4o-mini": { input: 0.15, cached: 0.075, output: 0.6 },
  "gemini-2.5-pro": { input: 1.25, cached: 0.3125, output: 10.0 },
};

async function postJson(url, headers, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} non-JSON response: ${text.slice(0, 400)}`);
  }
  if (!res.ok) {
    const errMsg = json?.error?.message || json?.message || text.slice(0, 400);
    throw new Error(`HTTP ${res.status}: ${errMsg}`);
  }
  return json;
}

export async function callOpenAiCompatible({ url, apiKey, model, systemPrompt, messages }) {
  const data = await postJson(
    url,
    { Authorization: `Bearer ${apiKey}` },
    {
      model,
      temperature: 0.2,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      tools: TOOL_DEFINITIONS.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
    }
  );
  const choice = data?.choices?.[0]?.message || {};
  const rawToolCalls = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
  const toolCalls = rawToolCalls.map((tc, idx) => {
    let parsedArgs = {};
    try {
      parsedArgs =
        typeof tc.function?.arguments === "string"
          ? JSON.parse(tc.function.arguments || "{}")
          : tc.function?.arguments || {};
    } catch {
      parsedArgs = {};
    }
    return { id: tc.id || `call_${idx}`, name: tc.function?.name || "", args: parsedArgs };
  });
  const usage = data?.usage || {};
  return {
    replyText: typeof choice.content === "string" ? choice.content : "",
    toolCalls,
    assistantHistoryMessage: {
      role: "assistant",
      content: choice.content ?? null,
      ...(rawToolCalls.length > 0 ? { tool_calls: rawToolCalls } : {}),
    },
    usage: {
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
    },
  };
}

export async function callGemini({ apiKey, model, systemPrompt, contents }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const data = await postJson(
    url,
    {},
    {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      tools: [
        {
          functionDeclarations: TOOL_DEFINITIONS.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ],
      generationConfig: { temperature: 0.2 },
    }
  );
  const content = data?.candidates?.[0]?.content || { role: "model", parts: [] };
  const parts = Array.isArray(content.parts) ? content.parts : [];
  const toolCalls = [];
  const texts = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (typeof p.text === "string") texts.push(p.text);
    if (p.functionCall?.name) {
      toolCalls.push({ id: `gem_${i}`, name: p.functionCall.name, args: p.functionCall.args || {} });
    }
  }
  const usage = data?.usageMetadata || {};
  return {
    replyText: texts.join("\n"),
    toolCalls,
    assistantHistoryMessage: content,
    usage: {
      promptTokens: usage.promptTokenCount ?? 0,
      completionTokens: usage.candidatesTokenCount ?? 0,
      cachedTokens: usage.cachedContentTokenCount ?? 0,
    },
  };
}

export async function callClaude({ url, apiKey, model, systemPrompt, messages }) {
  const data = await postJson(
    url,
    { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    {
      model,
      max_tokens: 4096,
      temperature: 0.2,
      system: systemPrompt,
      messages,
      tools: TOOL_DEFINITIONS.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      })),
    }
  );
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const toolCalls = [];
  const texts = [];
  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string") texts.push(b.text);
    if (b.type === "tool_use") {
      toolCalls.push({ id: b.id, name: b.name, args: b.input || {} });
    }
  }
  const usage = data?.usage || {};
  const cachedTokens = usage.cache_read_input_tokens ?? 0;
  const cacheCreation = usage.cache_creation_input_tokens ?? 0;
  return {
    replyText: texts.join("\n"),
    toolCalls,
    assistantHistoryMessage: { role: "assistant", content: blocks },
    usage: {
      promptTokens: (usage.input_tokens ?? 0) + cachedTokens + cacheCreation,
      completionTokens: usage.output_tokens ?? 0,
      cachedTokens,
    },
  };
}

export function estimateCostUsd(provider, model, usage) {
  const rate = PRICING_PER_1M[model] || PRICING_PER_1M[provider] || PRICING_PER_1M.openai;
  const uncachedPrompt = Math.max(0, usage.promptTokens - usage.cachedTokens);
  return (
    (uncachedPrompt * rate.input +
      usage.cachedTokens * rate.cached +
      usage.completionTokens * rate.output) /
    1_000_000
  );
}
