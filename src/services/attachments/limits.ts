// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiChatImage, AiChatPayloadMessage, AutonomyMode } from "../ai/types.ts";

export type { AiChatImage, AiChatPayloadMessage, AutonomyMode };

/** Shared attachment budgets enforced before heavy parsing/encoding. */
export const ATTACHMENT_LIMITS = {
  maxStagedFiles: 6,
  maxImages: 4,
  maxInlineTextBytes: 8 * 1024,
  maxTotalInlineChars: 16 * 1024,
  maxContextChars: 16_000,
  maxAggregateImageBytes: 8 * 1024 * 1024,
  globalTopK: 6,
} as const;

/** Normalizes legacy persisted mode values into `plan`, `auto`, or `review`. */
export function normalizeAutonomyMode(raw: string | null | undefined): AutonomyMode {
  if (raw === "plan" || raw === "planning" || raw === "read_only" || raw === "readonly") {
    return "plan";
  }
  if (
    raw === "auto" ||
    raw === "fast_apply" ||
    raw === "autonomous" ||
    raw === "build"
  ) {
    return "auto";
  }
  return "review";
}

export interface ProcessedAttachment {
  id: string;
  fileName: string;
  filePath: string;
  kind: "pdf" | "docx" | "text" | "image";
  sizeBytes: number;
  pageCount?: number;
  chunkCount: number;
  summary: string;
  inlineText?: string;
  imageDataUri?: string;
  mimeType?: string;
}

export interface AttachmentChunk {
  id: string;
  attachmentId: string;
  fileName: string;
  page?: number;
  chunkIndex: number;
  text: string;
}
