// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage } from "../ai/types.ts";

export function transcriptHasToolHistory(messages: AgentToolMessage[]): boolean {
  return messages.some(
    (m) =>
      m.role === "tool" ||
      (m.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length > 0)
  );
}

export function transcriptHasImages(messages: AgentToolMessage[]): boolean {
  return messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
}

export function estimateTranscriptTokens(messages: AgentToolMessage[]): number {
  let chars = 0;
  let imageTokens = 0;
  for (const msg of messages) {
    chars += (msg.content || "").length + 16;
    if (msg.toolCalls?.length) {
      for (const tc of msg.toolCalls) {
        chars += (tc.name || "").length + JSON.stringify(tc.arguments || {}).length + 40;
      }
    }
    if (msg.images?.length) {
      imageTokens += msg.images.length * 256;
    }
  }
  return Math.ceil(chars / 3.5) + imageTokens;
}
