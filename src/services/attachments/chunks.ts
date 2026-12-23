// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { ATTACHMENT_LIMITS, type AttachmentChunk, type ProcessedAttachment } from "./limits.ts";

/** Removes duplicate chunks that survive across consecutive agent turns. */
export function dedupeChunks(chunks: AttachmentChunk[]): AttachmentChunk[] {
  const seen = new Set<string>();
  const out: AttachmentChunk[] = [];
  for (const chunk of chunks) {
    if (seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    out.push(chunk);
  }
  return out;
}

function clipChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const suffix = "\n…[truncated]";
  return `${text.slice(0, Math.max(0, maxChars - suffix.length))}${suffix}`;
}

/**
 * Formats inline document text plus retrieved chunks under a strict global
 * budget: <= 8 KB per inline document, <= 16 KB of inline text in total and
 * <= 16,000 chars of final context per turn.
 */
export function formatAttachmentChunksContext(
  attachments: ProcessedAttachment[],
  retrievedChunks: AttachmentChunk[],
  maxContextChars = ATTACHMENT_LIMITS.maxContextChars
): string {
  const header = "Attached Hardware/Datasheet Context:\n";
  const separator = "\n\n---\n\n";
  let remaining = Math.max(0, maxContextChars - header.length);
  let inlineBudget = ATTACHMENT_LIMITS.maxTotalInlineChars;
  const sections: string[] = [];

  const pushSection = (section: string): boolean => {
    if (!section.trim()) return true;
    const cost = section.length + (sections.length > 0 ? separator.length : 0);
    if (cost > remaining) {
      if (remaining <= separator.length) return false;
      const clipped = clipChars(section, remaining - (sections.length > 0 ? separator.length : 0));
      if (clipped.trim()) sections.push(clipped);
      remaining = 0;
      return false;
    }
    sections.push(section);
    remaining -= cost;
    return true;
  };

  for (const chunk of dedupeChunks(retrievedChunks)) {
    const label =
      chunk.page !== undefined && chunk.page !== null
        ? `[Source: ${chunk.fileName}, Page ${chunk.page}]`
        : `[Source: ${chunk.fileName}]`;
    if (!pushSection(`${label}\n${chunk.text.trim()}`)) break;
  }

  for (const att of attachments) {
    if (att.kind === "image" || !att.inlineText) continue;
    if (remaining <= 0) break;
    const text = att.inlineText.trim();
    if (!text) continue;
    const budget = Math.min(ATTACHMENT_LIMITS.maxInlineTextBytes, inlineBudget, remaining);
    if (budget <= 0) break;
    const clipped = clipChars(text, budget);
    inlineBudget -= clipped.length;
    if (!pushSection(`[Source: ${att.fileName}]\n${clipped}`)) break;
  }

  if (sections.length === 0) return "";
  return `${header}${sections.join(separator)}`;
}
