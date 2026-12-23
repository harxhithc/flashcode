// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { AiToolCall } from "../ai.ts";

/**
 * Fallback parser: if a model emits `<flash_action type="..." ... />` XML instead of
 * native tool_calls, convert supported directives into synthetic `AiToolCall`s.
 */
export function extractInlineXmlToolCalls(reply: string, stepIdx: number): AiToolCall[] {
  if (!reply || !/<flash_action\b/i.test(reply)) return [];
  const calls: AiToolCall[] = [];
  const tagRe = /<flash_action\b([^>]*?)(?:\/>|>([\s\S]*?)<\/flash_action>)/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tagRe.exec(reply)) !== null) {
    const attrsRaw = match[1] || "";
    const body = (match[2] || "").trim();
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*"([^"]*)"/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrsRaw)) !== null) {
      if (am[1]) attrs[am[1].toLowerCase()] = am[2] ?? "";
    }
    const kind = (attrs.type || "").toLowerCase();
    idx++;
    const id = `xml_${stepIdx}_${idx}`;
    if (kind === "read_file" && attrs.path) {
      calls.push({ id, name: "read_file", arguments: { path: attrs.path } });
    } else if (kind === "list_workspace_files") {
      calls.push({ id, name: "list_workspace_files", arguments: {} });
    } else if (kind === "search_workspace" && attrs.query) {
      calls.push({ id, name: "search_workspace", arguments: { query: attrs.query } });
    } else if (kind === "find_files" && (attrs.pattern || attrs.query)) {
      calls.push({
        id,
        name: "find_files",
        arguments: { pattern: attrs.pattern || attrs.query, ...(attrs.scope ? { scope: attrs.scope } : {}) },
      });
    } else if (kind === "find_symbol" && (attrs.symbol || attrs.query)) {
      calls.push({
        id,
        name: "find_symbol",
        arguments: {
          symbol: attrs.symbol || attrs.query,
          ...(attrs.scope ? { scope: attrs.scope } : {}),
          ...(attrs.kind ? { kind: attrs.kind } : {}),
        },
      });
    } else if (kind === "list_libraries") {
      calls.push({
        id,
        name: "list_libraries",
        arguments: attrs.query ? { query: attrs.query } : {},
      });
    } else if (kind === "library_info" && (attrs.name || attrs.library)) {
      calls.push({
        id,
        name: "library_info",
        arguments: { name: attrs.name || attrs.library },
      });
    } else if (kind === "read_library_header" && (attrs.library || attrs.name)) {
      calls.push({
        id,
        name: "read_library_header",
        arguments: {
          library: attrs.library || attrs.name,
          ...(attrs.path ? { path: attrs.path } : {}),
          ...(attrs.start_line ? { start_line: Number(attrs.start_line) } : {}),
          ...(attrs.end_line ? { end_line: Number(attrs.end_line) } : {}),
        },
      });
    } else if (kind === "library_api" && (attrs.library || attrs.name)) {
      calls.push({
        id,
        name: "library_api",
        arguments: {
          library: attrs.library || attrs.name,
          ...(attrs.class_name || attrs.class ? { class_name: attrs.class_name || attrs.class } : {}),
          ...(attrs.symbol || attrs.query ? { symbol: attrs.symbol || attrs.query } : {}),
        },
      });
    } else if (kind === "library_examples" && (attrs.library || attrs.name)) {
      calls.push({
        id,
        name: "library_examples",
        arguments: {
          library: attrs.library || attrs.name,
          ...(attrs.query || attrs.symbol ? { query: attrs.query || attrs.symbol } : {}),
        },
      });
    } else if (kind === "library_migration" && (attrs.library || attrs.name)) {
      calls.push({
        id,
        name: "library_migration",
        arguments: {
          library: attrs.library || attrs.name,
          ...(attrs.symbol || attrs.removed_symbol ? { symbol: attrs.symbol || attrs.removed_symbol } : {}),
          ...(attrs.class_name || attrs.class ? { class_name: attrs.class_name || attrs.class } : {}),
          ...(attrs.from_version ? { from_version: attrs.from_version } : {}),
        },
      });
    } else if ((kind === "compile" || kind === "verify" || kind === "compile_active_sketch")) {
      calls.push({ id, name: "compile_active_sketch", arguments: {} });
    } else if (kind === "get_compile_diagnostics") {
      calls.push({
        id,
        name: "get_compile_diagnostics",
        arguments: attrs.max_diagnostics ? { max_diagnostics: Number(attrs.max_diagnostics) } : {},
      });
    } else if (kind === "edit_code" && attrs.path && body) {
      calls.push({
        id,
        name: "propose_file_edit",
        arguments: {
          path: attrs.path,
          new_content: body,
          summary: attrs.summary || `Updated ${attrs.path}`,
        },
      });
    } else if (kind === "apply_patch" && attrs.path && body) {
      calls.push({
        id,
        name: "apply_patch",
        arguments: {
          path: attrs.path,
          patch: body,
          summary: attrs.summary || `Patched ${attrs.path}`,
        },
      });
    }
  }
  return calls;
}
