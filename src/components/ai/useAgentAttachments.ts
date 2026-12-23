// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ATTACHMENT_LIMITS,
  type AiChatImage,
  type AttachmentChunk,
  type ProcessedAttachment,
} from "../../services/attachments/limits";
import {
  clearAgentAttachments,
  pickAttachmentPaths,
  processAgentAttachment,
  queryAttachmentChunks,
  removeAgentAttachment,
} from "../../services/attachments/ingestion";
import {
  dedupeChunks,
  formatAttachmentChunksContext,
} from "../../services/attachments/chunks";
import {
  enforceImagePayloadBudget,
  imagePayloadBytes,
} from "../../services/attachments/payload";
import { getErrorMessage, isTauri } from "../../services/utils";
import type { MessageAttachmentMeta } from "./types";

export function useAgentAttachments(
  isEnabled: () => boolean,
  getSketchDir?: () => string | undefined
) {
  const [attachments, setAttachments] = createSignal<ProcessedAttachment[]>([]);
  const [sessionDocs, setSessionDocs] = createSignal<ProcessedAttachment[]>([]);
  const [isDraggingOver, setIsDraggingOver] = createSignal(false);
  const [attachError, setAttachError] = createSignal<string | null>(null);

  const isLikelyImagePath = (p: string) => /\.(png|jpe?g|webp)$/i.test(p.trim());

  const addFilePaths = async (paths: string[]) => {
    setAttachError(null);
    for (const filePath of paths) {
      if (!filePath.trim()) continue;
      if (attachments().some((a) => a.filePath === filePath)) continue;

      const staged = attachments();
      if (staged.length >= ATTACHMENT_LIMITS.maxStagedFiles) {
        setAttachError(
          `Maximum ${ATTACHMENT_LIMITS.maxStagedFiles} attachments per message. Send or remove one first.`
        );
        return;
      }
      if (
        isLikelyImagePath(filePath) &&
        staged.filter((a) => a.kind === "image").length >= ATTACHMENT_LIMITS.maxImages
      ) {
        setAttachError(
          `Maximum ${ATTACHMENT_LIMITS.maxImages} images per message. Remove one before attaching another.`
        );
        continue;
      }
      try {
        const processed = await processAgentAttachment(filePath);
        const current = attachments();
        if (processed.kind === "image") {
          const images = current.filter((a) => a.kind === "image");
          if (images.length >= ATTACHMENT_LIMITS.maxImages) {
            setAttachError(
              `Maximum ${ATTACHMENT_LIMITS.maxImages} images per message. Remove one before attaching another.`
            );
            continue;
          }
          const totalBytes = images.reduce(
            (sum, img) =>
              sum +
              (img.imageDataUri
                ? imagePayloadBytes({ mimeType: img.mimeType || "", dataUri: img.imageDataUri })
                : 0),
            0
          );
          const nextBytes = processed.imageDataUri
            ? imagePayloadBytes({
                mimeType: processed.mimeType || "",
                dataUri: processed.imageDataUri,
              })
            : 0;
          if (totalBytes + nextBytes > ATTACHMENT_LIMITS.maxAggregateImageBytes) {
            setAttachError(
              "Combined image payload exceeds the 8 MB safe limit. Remove an image or attach a smaller schematic."
            );
            continue;
          }
        }
        setAttachments((prev) => [...prev, processed]);
      } catch (err: unknown) {
        setAttachError(getErrorMessage(err));
      }
    }
  };

  const handlePickFiles = async () => {
    try {
      const paths = await pickAttachmentPaths();
      if (paths.length > 0) {
        await addFilePaths(paths);
      }
    } catch (err: unknown) {
      setAttachError(getErrorMessage(err));
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    setAttachError(null);
  };

  const removeSessionDoc = (id: string) => {
    setSessionDocs((prev) => prev.filter((d) => d.id !== id));
    void removeAgentAttachment(id);
  };

  const clearAll = () => {
    setAttachments([]);
    setSessionDocs([]);
    setAttachError(null);
    void clearAgentAttachments();
  };

  /**
   * Captures staged turn attachments + session-indexed docs, clears the
   * composer staging bar immediately so chips don't linger, and returns
   * prompt context + image payloads + metadata for the user chat bubble.
   */
  const consumeStagedForSend = async (
    query: string
  ): Promise<{
    sentMeta: MessageAttachmentMeta[];
    attachmentContext: string;
    images: AiChatImage[];
  }> => {
    const staged = attachments();
    const sentMeta: MessageAttachmentMeta[] = staged.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      kind: a.kind,
      summary: a.summary,
    }));

    const existingDocs = sessionDocs();
    const mergedDocs = [...existingDocs];
    for (const att of staged) {
      if (att.kind !== "image" && !mergedDocs.some((d) => d.filePath === att.filePath)) {
        mergedDocs.push(att);
      }
    }
    if (staged.length > 0) {
      setSessionDocs(mergedDocs);
      setAttachments([]);
      setAttachError(null);
    }

    const rawImages: AiChatImage[] = [];
    for (const att of staged) {
      if (att.kind === "image" && att.imageDataUri && att.mimeType) {
        rawImages.push({ mimeType: att.mimeType, dataUri: att.imageDataUri });
      }
    }
    const { images } = enforceImagePayloadBudget(rawImages);

    if (mergedDocs.length === 0) {
      return { sentMeta, attachmentContext: "", images };
    }

    // One global, score-merged query instead of 4 * N_docs unbounded expansion.
    const hasIndexedDocs = mergedDocs.some((doc) => doc.chunkCount > 0);
    let retrievedChunks: AttachmentChunk[] = [];
    if (hasIndexedDocs) {
      const allowedIds = new Set(mergedDocs.map((doc) => doc.id));
      const hits = await queryAttachmentChunks(null, query, ATTACHMENT_LIMITS.globalTopK);
      retrievedChunks = dedupeChunks(hits).filter((chunk) => allowedIds.has(chunk.attachmentId));
    }

    // Demote inline documents that no longer fit the shared 16 KB inline budget
    // into chunk retrieval so their content is not silently lost.
    let inlineBudget = ATTACHMENT_LIMITS.maxTotalInlineChars;
    const budgetedDocs = mergedDocs.map((doc) => {
      if (!doc.inlineText) return doc;
      const len = doc.inlineText.trim().length;
      if (len <= inlineBudget) {
        inlineBudget -= len;
        return doc;
      }
      const remainder = inlineBudget;
      inlineBudget = 0;
      if (remainder > 0 && doc.chunkCount === 0) {
        return { ...doc, inlineText: doc.inlineText.slice(0, remainder) };
      }
      const { inlineText: _dropped, ...withoutInline } = doc;
      return withoutInline;
    });

    const attachmentContext = formatAttachmentChunksContext(budgetedDocs, retrievedChunks);
    return { sentMeta, attachmentContext, images };
  };

  // Drop stale datasheet state when the user switches sketches.
  let lastSketchDir: string | undefined;
  createEffect(() => {
    const dir = getSketchDir?.();
    if (lastSketchDir !== undefined && dir !== lastSketchDir) {
      clearAll();
    }
    lastSketchDir = dir;
  });

  onMount(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!isEnabled()) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDraggingOver(true);
        } else if (payload.type === "leave") {
          setIsDraggingOver(false);
        } else if (payload.type === "drop") {
          setIsDraggingOver(false);
          void addFilePaths(payload.paths);
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
  });

  return {
    attachments,
    sessionDocs,
    isDraggingOver,
    attachError,
    handlePickFiles,
    removeAttachment,
    removeSessionDoc,
    clearAll,
    consumeStagedForSend,
  };
}
