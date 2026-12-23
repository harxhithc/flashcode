// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { invokeCommand, isTauri } from "../ipc.ts";
import { logger } from "../logger.ts";
import type { AttachmentChunk, ProcessedAttachment } from "./limits.ts";

/** Opens the native attachment picker. Returns no paths outside the desktop runtime. */
export async function pickAttachmentPaths(): Promise<string[]> {
  if (!isTauri()) return [];
  return invokeCommand<string[]>("pick_attachment_paths");
}

/** Processes an attachment (PDF/DOCX/text/image) through the native engine. */
export async function processAgentAttachment(filePath: string): Promise<ProcessedAttachment> {
  if (!isTauri()) {
    throw new Error("File attachments require the FlashCode desktop runtime.");
  }
  return invokeCommand<ProcessedAttachment>("process_agent_attachment", { filePath });
}

/** Retrieves the top-K BM25-ranked chunks for an attachment. */
export async function queryAttachmentChunks(
  attachmentId: string | null,
  query: string,
  topK = 4
): Promise<AttachmentChunk[]> {
  if (!isTauri()) return [];
  return invokeCommand<AttachmentChunk[]>("query_attachment_chunks", {
    attachmentId,
    query,
    topK,
  });
}

/** Clears all session attachments from the native engine. */
export async function clearAgentAttachments(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invokeCommand<void>("clear_agent_attachments");
  } catch (err: unknown) {
    logger.debug("attachments", "non-fatal attachment cleanup failed", err);
  }
}

/** Removes a single indexed document from the native attachment store. */
export async function removeAgentAttachment(attachmentId: string): Promise<void> {
  if (!isTauri() || !attachmentId) return;
  try {
    await invokeCommand<void>("remove_agent_attachment", { attachmentId });
  } catch (err: unknown) {
    logger.debug("attachments", "non-fatal attachment removal failed", err);
  }
}
