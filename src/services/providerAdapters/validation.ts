// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai/types.ts";
import {
  canProviderAcceptTranscript,
  estimateRequestTokens,
  getRequestTokenLimit,
} from "./budget.ts";
import { getModelCapabilityProfile } from "./capabilities.ts";
import type { ModelCapabilityProfile } from "./types.ts";

export interface ValidatedChatPayloadInput {
  providerId: string;
  baseUrl: string;
  model: string;
  messages: AgentToolMessage[];
  maxTokens: number;
  enableTools: boolean;
  allowedTools?: string[] | undefined;
}

export function validateChatPayloadBeforeSend(
  input: ValidatedChatPayloadInput
): { ok: true; capabilities: ModelCapabilityProfile } | { ok: false; error: string } {
  if (!input.providerId.trim()) {
    return { ok: false, error: "Payload validation failed: missing providerId." };
  }
  if (!input.baseUrl.trim()) {
    return { ok: false, error: "Payload validation failed: missing baseUrl." };
  }
  if (!input.model.trim()) {
    return { ok: false, error: "Payload validation failed: missing model." };
  }
  if (!Array.isArray(input.messages) || input.messages.length === 0) {
    return { ok: false, error: "Payload validation failed: messages cannot be empty." };
  }
  if (!Number.isFinite(input.maxTokens) || input.maxTokens <= 0) {
    return { ok: false, error: "Payload validation failed: maxTokens must be positive." };
  }

  const capabilities = getModelCapabilityProfile(
    input.providerId,
    input.model,
    input.baseUrl
  );

  const compat = canProviderAcceptTranscript(
    capabilities,
    input.messages,
    input.maxTokens
  );
  if (!compat.compatible) {
    return { ok: false, error: `Payload validation failed: ${compat.reason}` };
  }

  const requestLimit = getRequestTokenLimit(capabilities);
  if (requestLimit !== undefined) {
    const estimated = estimateRequestTokens({
      capability: capabilities,
      messages: input.messages,
      maxTokens: input.maxTokens,
      enableTools: input.enableTools,
      allowedTools: input.allowedTools,
    });
    if (estimated > requestLimit) {
      return {
        ok: false,
        error: `Payload validation failed: estimated request (~${estimated} tokens including tool schemas and maxTokens) exceeds ${capabilities.rateLimitProfile} token budget (${requestLimit} TPM).`,
      };
    }
  }

  if (input.enableTools && !capabilities.supportsNativeTools) {
    return {
      ok: false,
      error: `Payload validation failed: '${input.model}' does not support native tools.`,
    };
  }
  if (
    input.enableTools &&
    input.allowedTools &&
    input.allowedTools.length > capabilities.maxTools
  ) {
    return {
      ok: false,
      error: `Payload validation failed: ${input.allowedTools.length} tools exceed maxTools (${capabilities.maxTools}).`,
    };
  }

  const openIds = new Set<string>();
  const matchedIds = new Set<string>();
  for (let i = 0; i < input.messages.length; i++) {
    const msg = input.messages[i]!;
    if (msg.role === "assistant" && msg.toolCalls?.length) {
      if (openIds.size !== matchedIds.size) {
        return {
          ok: false,
          error: `Payload validation failed: unmatched assistant toolCalls before message ${i}.`,
        };
      }
      openIds.clear();
      matchedIds.clear();
      for (const tc of msg.toolCalls) {
        const id = (tc.id || "").trim();
        const name = (tc.name || "").trim();
        if (!id || !name) {
          return {
            ok: false,
            error: `Payload validation failed: assistant toolCall missing id or name at message ${i}.`,
          };
        }
        if (openIds.has(id)) {
          return {
            ok: false,
            error: `Payload validation failed: duplicate toolCall id '${id}' at message ${i}.`,
          };
        }
        openIds.add(id);
      }
    } else if (msg.role === "tool") {
      const callId = (msg.toolCallId || "").trim();
      if (!callId || !openIds.has(callId) || matchedIds.has(callId)) {
        return {
          ok: false,
          error: `Payload validation failed: invalid or orphan tool result '${callId}' at message ${i}.`,
        };
      }
      matchedIds.add(callId);
      if (capabilities.requiresToolResultName && !(msg.toolName || "").trim()) {
        return {
          ok: false,
          error: `Payload validation failed: tool dialect '${capabilities.toolDialect}' requires toolName at message ${i}.`,
        };
      }
    } else if (openIds.size !== matchedIds.size) {
      return {
        ok: false,
        error: `Payload validation failed: assistant toolCalls lacked results before message ${i}.`,
      };
    } else {
      openIds.clear();
      matchedIds.clear();
    }
  }

  if (openIds.size !== matchedIds.size) {
    return {
      ok: false,
      error: "Payload validation failed: trailing assistant toolCalls lack tool results.",
    };
  }

  return { ok: true, capabilities };
}
