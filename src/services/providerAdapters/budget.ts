// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai/types.ts";
import {
  estimateTranscriptTokens,
  transcriptHasImages,
  transcriptHasToolHistory,
} from "./transcript.ts";
import type { ModelCapabilityProfile } from "./types.ts";

/**
 * Conservative per-request token ceiling for providers with a tight tokens-per-minute
 * tier. Groq's free_fast models (notably openai/gpt-oss-120b) enforce an 8000 TPM
 * limit that includes the prompt, tool schemas, and reserved completion tokens.
 */
export const FREE_FAST_REQUEST_TOKEN_LIMIT = 8_000;
export const REQUEST_BUDGET_SAFETY_TOKENS = 192;
export const MIN_REQUEST_MAX_TOKENS = 256;

/**
 * Rough per-tool schema cost (tokens) matching the serialized OpenAI tool schemas.
 * Kept conservative so free-tier requests include the full serialized tool payload
 * in the TPM budget rather than only message text.
 */
const TOOL_SCHEMA_TOKEN_ESTIMATES: Record<string, number> = {
  read_file: 270,
  list_workspace_files: 90,
  search_workspace: 290,
  find_files: 280,
  find_symbol: 365,
  list_libraries: 215,
  library_info: 165,
  read_library_header: 330,
  library_api: 540,
  library_examples: 260,
  library_migration: 330,
  apply_patch: 730,
  propose_file_edit: 290,
  compile_active_sketch: 115,
  set_target_board: 130,
  search_and_install_library: 175,
  query_attachment_chunks: 285,
  read_serial_snapshot: 165,
  get_compile_diagnostics: 160,
};
const DEFAULT_TOOL_SCHEMA_TOKENS = 320;

export function getRequestTokenLimit(
  capability: Pick<ModelCapabilityProfile, "rateLimitProfile"> | undefined
): number | undefined {
  if (!capability) return undefined;
  if (capability.rateLimitProfile === "free_fast") {
    return FREE_FAST_REQUEST_TOKEN_LIMIT;
  }
  return undefined;
}

export function estimateToolSchemaTokens(
  capability:
    | (Pick<ModelCapabilityProfile, "supportsNativeTools"> &
        Partial<Pick<ModelCapabilityProfile, "maxTools" | "schemaComplexity">>)
    | undefined,
  enableTools: boolean,
  allowedTools?: string[]
): number {
  const maxTools = capability?.maxTools ?? 32;
  if (!enableTools || !capability || !capability.supportsNativeTools || maxTools <= 0) {
    return 0;
  }
  const names = allowedTools ?? Object.keys(TOOL_SCHEMA_TOKEN_ESTIMATES);
  let tokens = 0;
  for (const name of names.slice(0, maxTools)) {
    tokens += TOOL_SCHEMA_TOKEN_ESTIMATES[name] ?? DEFAULT_TOOL_SCHEMA_TOKENS;
  }
  const complexity = capability.schemaComplexity ?? "standard";
  const complexityScale =
    complexity === "simple" ? 0.65 : complexity === "full" ? 1.15 : 1;
  return Math.ceil(tokens * complexityScale) + 24;
}

export function estimateRequestTokens(params: {
  capability:
    | (Pick<ModelCapabilityProfile, "supportsNativeTools" | "rateLimitProfile"> &
        Partial<Pick<ModelCapabilityProfile, "maxTools" | "schemaComplexity">>)
    | undefined;
  messages: AgentToolMessage[];
  maxTokens: number;
  enableTools: boolean;
  allowedTools?: string[] | undefined;
}): number {
  const transcriptTokens = estimateTranscriptTokens(params.messages);
  const toolTokens = estimateToolSchemaTokens(
    params.capability,
    params.enableTools,
    params.allowedTools
  );
  return transcriptTokens + toolTokens + Math.max(0, Math.round(params.maxTokens)) + 16;
}

export interface RequestBudgetPlan {
  requestLimit?: number | undefined;
  toolTokens: number;
  maxTokens: number;
  messageTokenBudget: number;
  transcriptTokens: number;
  estimatedTokens: number;
}

/**
 * Computes a feasible request budget for providers with a per-request/TPM cap.
 * Preserves the requested output reservation when possible, otherwise shrinks it
 * to leave room for prompt/tool context while keeping a usable completion reserve.
 */
export function planRequestBudget(params: {
  capability:
    | (Pick<ModelCapabilityProfile, "supportsNativeTools" | "rateLimitProfile"> &
        Partial<Pick<ModelCapabilityProfile, "maxTools" | "schemaComplexity">>)
    | undefined;
  messages: AgentToolMessage[];
  maxTokens: number;
  enableTools: boolean;
  allowedTools?: string[] | undefined;
  budgetScale?: number | undefined;
}): RequestBudgetPlan {
  const baseLimit = getRequestTokenLimit(params.capability);
  const transcriptTokens = estimateTranscriptTokens(params.messages);
  const toolTokens = estimateToolSchemaTokens(
    params.capability,
    params.enableTools,
    params.allowedTools
  );
  const requestedMax = Math.max(
    1,
    Math.round(Number.isFinite(params.maxTokens) ? params.maxTokens : MIN_REQUEST_MAX_TOKENS)
  );
  if (!baseLimit) {
    return {
      requestLimit: undefined,
      toolTokens,
      maxTokens: requestedMax,
      messageTokenBudget: Number.POSITIVE_INFINITY,
      transcriptTokens,
      estimatedTokens: transcriptTokens + toolTokens + requestedMax + 16,
    };
  }
  const scale = Math.min(1, Math.max(0.2, params.budgetScale ?? 1));
  const requestLimit = Math.max(MIN_REQUEST_MAX_TOKENS * 2, Math.floor(baseLimit * scale));
  const available = Math.max(0, requestLimit - toolTokens - REQUEST_BUDGET_SAFETY_TOKENS);
  // Reserve at least a quarter of the remaining window for messages so shrinking
  // maxTokens is preferred over discarding useful conversation context.
  const minMessageReserve = Math.min(1024, Math.max(128, Math.floor(available * 0.2)));
  let maxTokens = Math.min(requestedMax, Math.max(MIN_REQUEST_MAX_TOKENS, available - minMessageReserve));
  maxTokens = Math.max(MIN_REQUEST_MAX_TOKENS, maxTokens);
  if (available < maxTokens + 128) {
    maxTokens = Math.max(MIN_REQUEST_MAX_TOKENS, available - 128);
  }
  maxTokens = Math.min(requestedMax, maxTokens);
  const messageTokenBudget = Math.max(0, available - maxTokens);
  return {
    requestLimit,
    toolTokens,
    maxTokens,
    messageTokenBudget,
    transcriptTokens,
    estimatedTokens: transcriptTokens + toolTokens + maxTokens + 16,
  };
}

export function canProviderAcceptTranscript(
  capability: ModelCapabilityProfile,
  messages: AgentToolMessage[],
  maxTokens?: number
): { compatible: true } | { compatible: false; reason: string } {
  const hasTools = transcriptHasToolHistory(messages);
  if (hasTools && !capability.supportsNativeTools) {
    return {
      compatible: false,
      reason: "Candidate model does not support native tool history mid-run.",
    };
  }
  if (hasTools && capability.requiresToolResultName) {
    const missingToolName = messages.some(
      (m) => m.role === "tool" && !(m.toolName || "").trim()
    );
    if (missingToolName) {
      return {
        compatible: false,
        reason: "Transcript contains tool results without required tool names.",
      };
    }
  }
  if (transcriptHasImages(messages) && !capability.supportsVision) {
    return {
      compatible: false,
      reason: "Candidate model does not support image inputs in transcript.",
    };
  }
  const estTokens = estimateTranscriptTokens(messages);
  const outputReserve = Math.min(
    maxTokens ?? capability.maxOutputTokens,
    capability.maxOutputTokens,
    1024
  );
  if (estTokens + outputReserve > capability.contextWindow) {
    return {
      compatible: false,
      reason: `Transcript (~${estTokens} tokens) exceeds provider context window (${capability.contextWindow}).`,
    };
  }
  return { compatible: true };
}
