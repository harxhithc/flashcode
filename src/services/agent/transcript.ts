// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AgentToolMessage, AiToolCall } from "../ai.ts";

const DEFAULT_COMPACTION_MAX_CHARS = 48_000;

export interface TranscriptRepairReport {
  messages: AgentToolMessage[];
  repairs: string[];
}

/**
 * Validates and repairs an agent transcript before sending it to any model provider:
 * - removes assistant tool calls with empty names
 * - repairs empty or duplicate tool call IDs while keeping matching tool results linked
 * - enforces 1-to-1 adjacency between assistant toolCalls and role:"tool" results
 * - populates missing toolName on tool results from the matching assistant toolCall
 * - drops orphan tool results and strips unmatched assistant toolCalls
 */
export function repairAgentTranscript(
  messages: AgentToolMessage[]
): TranscriptRepairReport {
  interface OpenCall {
    origId: string;
    effectiveId: string;
    name: string;
    matched: boolean;
  }

  const out: AgentToolMessage[] = [];
  const usedIds = new Set<string>();
  const openCalls: OpenCall[] = [];
  let openAssistantIdx: number | null = null;
  let repairSeq = 0;
  const repairs: string[] = [];

  const finalizeOpenAssistant = () => {
    if (openAssistantIdx === null) {
      openCalls.length = 0;
      return;
    }
    const idx = openAssistantIdx;
    openAssistantIdx = null;
    const matchedIds = new Set(
      openCalls.filter((c) => c.matched).map((c) => c.effectiveId)
    );
    const totalCalls = openCalls.length;
    openCalls.length = 0;

    if (matchedIds.size === totalCalls) return;

    repairs.push(
      `Dropped ${totalCalls - matchedIds.size} unmatched assistant tool call(s)`
    );
    const assistantMsg = out[idx];
    if (!assistantMsg) return;
    const remaining = (assistantMsg.toolCalls || []).filter((tc) =>
      matchedIds.has(tc.id)
    );
    if (remaining.length > 0) {
      out[idx] = { ...assistantMsg, toolCalls: remaining };
      return;
    }
    if ((assistantMsg.content || "").trim()) {
      const { toolCalls: _removed, ...rest } = assistantMsg;
      out[idx] = rest;
    } else {
      out.splice(idx, 1);
    }
  };

  for (const rawMsg of messages) {
    if (!rawMsg) continue;
    const content =
      typeof rawMsg.content === "string"
        ? rawMsg.content
        : String(rawMsg.content ?? "");

    if (
      rawMsg.role === "assistant" &&
      Array.isArray(rawMsg.toolCalls) &&
      rawMsg.toolCalls.length > 0
    ) {
      finalizeOpenAssistant();

      const cleanedCalls: AiToolCall[] = [];
      for (const tc of rawMsg.toolCalls) {
        const trimmedName = typeof tc?.name === "string" ? tc.name.trim() : "";
        if (!trimmedName) {
          repairs.push("Removed tool call with empty tool name");
          continue;
        }
        const origId = typeof tc.id === "string" ? tc.id.trim() : "";
        let effectiveId = origId;
        if (!effectiveId || usedIds.has(effectiveId)) {
          repairs.push(
            !effectiveId
              ? `Repaired empty tool call ID for ${trimmedName}`
              : `Repaired duplicate tool call ID '${origId}'`
          );
          do {
            repairSeq += 1;
            effectiveId = origId
              ? `${origId}_${repairSeq}`
              : `call_repaired_${repairSeq}`;
          } while (usedIds.has(effectiveId));
        }
        usedIds.add(effectiveId);
        cleanedCalls.push({
          ...tc,
          id: effectiveId,
          name: trimmedName,
          arguments:
            tc.arguments && typeof tc.arguments === "object"
              ? tc.arguments
              : {},
        });
        openCalls.push({
          origId,
          effectiveId,
          name: trimmedName,
          matched: false,
        });
      }

      if (cleanedCalls.length === 0) {
        if (content.trim()) {
          const { toolCalls: _removed, ...rest } = rawMsg;
          out.push({ ...rest, content });
        }
        continue;
      }

      openAssistantIdx = out.length;
      out.push({ ...rawMsg, content, toolCalls: cleanedCalls });
      continue;
    }

    if (rawMsg.role === "tool") {
      if (openCalls.length === 0) {
        repairs.push(
          `Dropped orphan tool result (${rawMsg.toolCallId || rawMsg.toolName || "unknown"})`
        );
        continue;
      }

      const rawId =
        typeof rawMsg.toolCallId === "string" ? rawMsg.toolCallId.trim() : "";
      const rawName =
        typeof rawMsg.toolName === "string" ? rawMsg.toolName.trim() : "";

      let matchPos = -1;
      if (rawId) {
        matchPos = openCalls.findIndex(
          (c) => !c.matched && (c.effectiveId === rawId || c.origId === rawId)
        );
      } else if (rawName) {
        matchPos = openCalls.findIndex(
          (c) => !c.matched && c.name === rawName
        );
      } else {
        matchPos = openCalls.findIndex((c) => !c.matched);
      }

      if (matchPos === -1) {
        repairs.push(
          `Dropped unmatched or duplicate tool result (${rawId || rawName || "unknown"})`
        );
        continue;
      }

      const matched = openCalls[matchPos]!;
      matched.matched = true;
      if (rawId !== matched.effectiveId) {
        repairs.push(
          `Linked tool result '${rawId || "<empty>"}' to '${matched.effectiveId}'`
        );
      }
      const resolvedName = rawName || matched.name;
      if (!rawName) {
        repairs.push(
          `Resolved missing toolName '${resolvedName}' for '${matched.effectiveId}'`
        );
      }
      out.push({
        ...rawMsg,
        content,
        toolCallId: matched.effectiveId,
        toolName: resolvedName,
      });
      continue;
    }

    finalizeOpenAssistant();
    if (rawMsg.role === "assistant" && Array.isArray(rawMsg.toolCalls)) {
      const { toolCalls: _empty, ...rest } = rawMsg;
      out.push({ ...rest, content });
    } else {
      out.push({ ...rawMsg, content });
    }
  }

  finalizeOpenAssistant();
  return { messages: out, repairs };
}

export function validateAgentTranscript(
  messages: AgentToolMessage[]
): AgentToolMessage[] {
  return repairAgentTranscript(messages).messages;
}

export const CACHEABLE_READ_TOOLS = new Set([
  "read_file",
  "list_workspace_files",
  "search_workspace",
  "find_files",
  "find_symbol",
  "list_libraries",
  "library_info",
  "read_library_header",
  "library_api",
  "library_examples",
  "library_migration",
  "query_attachment_chunks",
]);

export function isCompactedToolContent(content: string | undefined): boolean {
  if (!content || !content.startsWith("{") || !content.includes('"compacted":true')) {
    return false;
  }
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    return parsed.compacted === true;
  } catch {
    return false;
  }
}

function summarizeCompactedTarget(
  bundleMessages: AgentToolMessage[],
  toolCallId?: string
): string | undefined {
  const assistantMsg = bundleMessages[0];
  const tc = assistantMsg?.toolCalls?.find((c) => c.id === toolCallId);
  const args = tc?.arguments;
  if (!args || typeof args !== "object") return undefined;
  const raw =
    args.path ??
    args.file ??
    args.symbol ??
    args.query ??
    args.library ??
    args.library_name ??
    args.header;
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return raw.trim().slice(0, 80);
}

export function groupTranscriptTurns(
  messages: AgentToolMessage[],
  opts?: { clone?: boolean; skipPinnedRepair?: boolean }
): AgentToolMessage[][] {
  const clone = opts?.clone ?? false;
  const skipPinnedRepair = opts?.skipPinnedRepair ?? false;
  const groups: AgentToolMessage[][] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (
      msg.role === "assistant" &&
      Array.isArray(msg.toolCalls) &&
      msg.toolCalls.length > 0
    ) {
      const bundle: AgentToolMessage[] = [clone ? { ...msg } : msg];
      while (i + 1 < messages.length && messages[i + 1]?.role === "tool") {
        i += 1;
        const toolMsg = messages[i]!;
        bundle.push(clone ? { ...toolMsg } : toolMsg);
      }
      groups.push(bundle);
    } else if (!(skipPinnedRepair && msg.content?.startsWith("[PINNED_REPAIR_CONTEXT]"))) {
      groups.push([clone ? { ...msg } : msg]);
    }
  }
  return groups;
}

export function compactMessagesForModel(
  messages: AgentToolMessage[],
  maxChars: number = DEFAULT_COMPACTION_MAX_CHARS
): AgentToolMessage[] {
  const totalLen = (list: AgentToolMessage[]) =>
    list.reduce((acc, m) => acc + (m.content?.length || 0) + (m.toolCalls ? 220 : 0), 0);

  if (totalLen(messages) <= maxChars) return messages;

  const sanitized = validateAgentTranscript(messages).map((m) => ({ ...m }));
  if (totalLen(sanitized) <= maxChars) return sanitized;

  interface MessageGroup {
    messages: AgentToolMessage[];
    isUser: boolean;
    isPinnedRepair: boolean;
    protected: boolean;
  }

  const groups: MessageGroup[] = groupTranscriptTurns(sanitized).map((bundle) => {
    const first = bundle[0]!;
    const isToolBundle =
      bundle.length > 1 ||
      (first.role === "assistant" && Array.isArray(first.toolCalls) && first.toolCalls.length > 0);
    return {
      messages: bundle,
      isUser: !isToolBundle && first.role === "user",
      isPinnedRepair: !isToolBundle && Boolean(first.content?.startsWith("[PINNED_REPAIR_CONTEXT]")),
      protected: false,
    };
  });

  if (groups.length === 0) return [];

  let latestPinnedGroupIdx = -1;
  for (let g = groups.length - 1; g >= 0; g--) {
    if (groups[g]?.isPinnedRepair) {
      latestPinnedGroupIdx = g;
      break;
    }
  }

  // Protect system (0), initial user goal (1 when system is at 0),
  // latest pinned repair context, and the entire most recent turn/group.
  groups[0]!.protected = true;
  if (groups.length > 1 && groups[0]!.messages[0]?.role === "system") {
    groups[1]!.protected = true;
  }
  if (latestPinnedGroupIdx >= 0) {
    groups[latestPinnedGroupIdx]!.protected = true;
  }
  groups[groups.length - 1]!.protected = true;

  const groupLen = (list: MessageGroup[]) =>
    list.reduce((acc, g) => acc + totalLen(g.messages), 0);

  // Pass 1: shrink bulky tool outputs oldest-first, stopping as soon as we fit within maxChars
  for (const g of groups) {
    if (g.protected) continue;
    if (groupLen(groups) <= maxChars) break;
    for (const m of g.messages) {
      if (m.role === "tool" && m.content.length > 180) {
        const target = summarizeCompactedTarget(g.messages, m.toolCallId);
        m.content = JSON.stringify({
          compacted: true,
          tool: m.toolName || "tool",
          ...(target ? { target } : {}),
        });
        if (groupLen(groups) <= maxChars) break;
      }
    }
  }

  if (groupLen(groups) <= maxChars) {
    return groups.flatMap((g) => g.messages);
  }

  // Pass 2: drop non-protected user messages and stale pinned repair contexts
  const filtered = groups.filter((g) => g.protected || (!g.isUser && !g.isPinnedRepair));
  if (groupLen(filtered) <= maxChars) {
    return filtered.flatMap((g) => g.messages);
  }

  // Pass 3: drop oldest non-protected groups as atomic units (assistant + tool results together)
  const trimmed = [...filtered];
  while (groupLen(trimmed) > maxChars) {
    const dropIdx = trimmed.findIndex((g) => !g.protected);
    if (dropIdx === -1) break;
    trimmed.splice(dropIdx, 1);
  }

  return trimmed.flatMap((g) => g.messages);
}
