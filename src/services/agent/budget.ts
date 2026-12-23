// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai.ts";
import type { ModelCapabilityProfile } from "../providerAdapters/types.ts";
import {
  REQUEST_BUDGET_SAFETY_TOKENS,
  estimateRequestTokens,
  estimateToolSchemaTokens,
  planRequestBudget,
} from "../providerAdapters/budget.ts";
import { estimateTranscriptTokens } from "../providerAdapters/transcript.ts";
import { compactMessagesForModel, validateAgentTranscript } from "./transcript.ts";

export const DEFAULT_AGENT_CONTEXT_CHARS = 48_000;
export const MAX_INLINE_CURRENT_CODE_CHARS = 2_500;

export interface ModelBudgetCapability {
  contextWindow?: number | undefined;
  smallModelMode?: boolean | undefined;
  rateLimitProfile?: ModelCapabilityProfile["rateLimitProfile"] | undefined;
}

/**
 * Dynamic preflight context-pack token budget tailored to provider TPM limits
 * and model context windows (tight for small / free_fast Groq 8k TPM, generous
 * for free_standard / standard 128k–1M models so Turn 1 stays self-contained).
 */
export function computePreflightTokenBudget(capability?: ModelBudgetCapability): number {
  if (!capability) return 1_800;
  const cw = capability.contextWindow ?? 0;
  if (capability.smallModelMode || (cw > 0 && cw <= 32_768)) {
    return 1_000;
  }
  if (capability.rateLimitProfile === "free_fast") {
    return 1_800;
  }
  if (cw >= 500_000) {
    return 4_000;
  }
  if (cw >= 128_000) {
    return 3_200;
  }
  return 1_800;
}

/**
 * Maximum active-file length inlined on Turn 1 so typical sketches arrive in full
 * without spending an extra `read_file` API call.
 */
export function computeInlineCurrentCodeChars(capability?: ModelBudgetCapability): number {
  if (!capability) return MAX_INLINE_CURRENT_CODE_CHARS;
  const cw = capability.contextWindow ?? 0;
  if (capability.smallModelMode || (cw > 0 && cw <= 32_768)) {
    return MAX_INLINE_CURRENT_CODE_CHARS;
  }
  if (capability.rateLimitProfile === "free_fast") {
    return MAX_INLINE_CURRENT_CODE_CHARS;
  }
  if (cw >= 500_000) {
    return 12_000;
  }
  if (cw >= 128_000) {
    return 8_000;
  }
  return MAX_INLINE_CURRENT_CODE_CHARS;
}

/**
 * Compute per-model prompt/history character budget from context window and rate-limit tier.
 * Keeps tight 16k-32k windows compact while giving 128k-1M models room to retain active reads.
 */
export function computeContextBudgetChars(capability?: {
  contextWindow?: number | undefined;
  rateLimitProfile?: ModelCapabilityProfile["rateLimitProfile"] | undefined;
}): number {
  const cw = capability?.contextWindow;
  if (!cw || cw <= 0) return DEFAULT_AGENT_CONTEXT_CHARS;
  if (cw <= 32_768) {
    return Math.max(6_000, Math.floor(cw * 0.2));
  }
  if (capability?.rateLimitProfile === "free_fast") {
    return Math.min(40_000, Math.floor(cw * 0.32));
  }
  return Math.min(120_000, Math.floor(cw * 0.35));
}

/**
 * Keep the parts of compiler stderr that actually explain a failure:
 * diagnostics, include/required-from notes, and the "Used library"/"Used platform"
 * tables (which carry the installed version + path needed to resolve API mismatches).
 */
export function compactCompilerStderr(raw: string, maxChars: number): string {
  if (!raw.trim()) return "";
  const kept: string[] = [];
  const seenDiagLines = new Set<string>();
  let inUsageBlock = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(Used library|Used platform|Multiple libraries were found)/i.test(line)) {
      inUsageBlock = true;
      kept.push(line);
      continue;
    }
    if (inUsageBlock) {
      if (!line.trim()) {
        inUsageBlock = false;
      }
      kept.push(line);
      continue;
    }
    if (
      /\b(error|warning|note):/i.test(line) ||
      /^\s*(In file included from|required from|from )/i.test(line) ||
      /\.(?:h|hh|hpp|hxx|c|cc|cpp|cxx|ino):\d+(?::\d+)?/i.test(line)
    ) {
      const normalized = line.trim().replace(/\s+/g, " ");
      if (normalized && seenDiagLines.has(normalized)) {
        continue;
      }
      if (normalized) seenDiagLines.add(normalized);
      kept.push(line);
    }
  }
  const text = kept.join("\n").trim();
  if (!text) return raw.slice(0, maxChars);
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

export interface FittedAgentRequest {
  messages: AgentToolMessage[];
  maxTokens: number;
  estimatedTokens: number;
  requestLimit?: number | undefined;
  changed: boolean;
}

export function messagesSerializedLength(messages: AgentToolMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += (m.content?.length || 0) + (m.toolCalls ? 220 : 0);
  }
  return total;
}

/**
 * Fits an outgoing agent request into a provider's per-request/TPM token budget by
 * shrinking the completion reservation and compacting/trimming conversation history
 * (tool schemas + messages + maxTokens are all accounted for). No-op for providers
 * without a tight TPM profile.
 */
export function fitMessagesToRequestBudget(params: {
  capability:
    | (Pick<ModelCapabilityProfile, "supportsNativeTools" | "rateLimitProfile"> &
        Partial<Pick<ModelCapabilityProfile, "maxTools" | "schemaComplexity">>)
    | undefined;
  messages: AgentToolMessage[];
  maxTokens: number;
  enableTools: boolean;
  allowedTools?: string[] | undefined;
  budgetScale?: number | undefined;
  forceCompact?: boolean | undefined;
}): FittedAgentRequest {
  const firstPlan = planRequestBudget({
    capability: params.capability,
    messages: params.messages,
    maxTokens: params.maxTokens,
    enableTools: params.enableTools,
    allowedTools: params.allowedTools,
    budgetScale: params.budgetScale,
  });
  if (firstPlan.requestLimit === undefined) {
    return {
      messages: params.messages,
      maxTokens: firstPlan.maxTokens,
      estimatedTokens: firstPlan.estimatedTokens,
      requestLimit: undefined,
      changed: false,
    };
  }

  let maxTokens = firstPlan.maxTokens;
  let messageTokenBudget = firstPlan.messageTokenBudget;
  const toolTokens = estimateToolSchemaTokens(
    params.capability,
    params.enableTools,
    params.allowedTools
  );
  let fitted = params.messages;
  let transcriptTokens = estimateTranscriptTokens(fitted);
  let changed = params.maxTokens !== maxTokens;

  const compactOnce = (budgetTokens: number): boolean => {
    const before = messagesSerializedLength(fitted);
    const beforeTranscript = estimateTranscriptTokens(fitted);
    if (beforeTranscript <= budgetTokens && !params.forceCompact) return false;
    let charBudget = Math.max(160, Math.floor(budgetTokens * 3.5) - 32);
    for (let pass = 0; pass < 4; pass++) {
      const next = compactMessagesForModel(fitted, charBudget);
      const nextTranscript = estimateTranscriptTokens(next);
      const nextLen = messagesSerializedLength(next);
      const shrank = next !== fitted || nextLen < before || nextTranscript < beforeTranscript;
      fitted = next;
      transcriptTokens = nextTranscript;
      if (shrank) changed = true;
      if (transcriptTokens <= budgetTokens) return shrank;
      if (!shrank) break;
      const ratio = budgetTokens > 0 ? transcriptTokens / budgetTokens : 2;
      charBudget = Math.max(120, Math.floor(charBudget / Math.max(1.25, ratio * 1.15)));
    }
    return changed;
  };

  compactOnce(messageTokenBudget);

  // If protected context still exceeds the message budget, reclaim space from the
  // completion reserve (down to the floor) before giving up on this provider.
  if (transcriptTokens > messageTokenBudget && maxTokens > 256) {
    const limit = firstPlan.requestLimit;
    const available = Math.max(0, limit - toolTokens - REQUEST_BUDGET_SAFETY_TOKENS);
    const reducedMax = Math.max(256, Math.min(maxTokens, available - transcriptTokens - 64));
    if (reducedMax < maxTokens) {
      maxTokens = reducedMax;
      changed = true;
      messageTokenBudget = Math.max(0, available - maxTokens);
      compactOnce(messageTokenBudget);
    }
  }

  // Last resort: protected context (system prompt + initial user goal) can still
  // exceed a tight budget on its own. Trim the largest non-system message contents
  // first so messages[0] (system prefix) stays byte-identical whenever possible.
  if (transcriptTokens > messageTokenBudget) {
    let working = fitted.map((m) => ({ ...m }));
    for (let pass = 0; pass < 16 && transcriptTokens > messageTokenBudget; pass++) {
      let longestIdx = -1;
      let longestLen = 0;
      for (let i = 0; i < working.length; i++) {
        if (i === 0 && working[i]?.role === "system") continue;
        const len = working[i]?.content?.length || 0;
        if (len > longestLen) {
          longestLen = len;
          longestIdx = i;
        }
      }
      if (longestIdx < 0 || longestLen <= 200) {
        const sysLen = working[0]?.content?.length || 0;
        if (working[0]?.role === "system" && sysLen > 200) {
          longestIdx = 0;
          longestLen = sysLen;
        } else {
          break;
        }
      }
      const targetLen = Math.max(160, Math.floor(longestLen * 0.5));
      const content = working[longestIdx]!.content || "";
      const head = content.slice(0, Math.floor(targetLen * 0.6));
      const tail = content.slice(content.length - Math.floor(targetLen * 0.4));
      working[longestIdx] = {
        ...working[longestIdx]!,
        content: `${head}\n...[truncated to fit request token budget]...\n${tail}`,
      };
      const nextTranscript = estimateTranscriptTokens(working);
      if (nextTranscript >= transcriptTokens) break;
      transcriptTokens = nextTranscript;
      changed = true;
      fitted = working;
      working = working.map((m) => ({ ...m }));
    }
  }

  const finalMessages =
    fitted === params.messages ? fitted : validateAgentTranscript(fitted);
  const estimated = estimateRequestTokens({
    capability: params.capability,
    messages: finalMessages,
    maxTokens,
    enableTools: params.enableTools,
    allowedTools: params.allowedTools,
  });
  return {
    messages: finalMessages,
    maxTokens,
    estimatedTokens: estimated,
    requestLimit: firstPlan.requestLimit,
    changed: changed || finalMessages !== params.messages,
  };
}
