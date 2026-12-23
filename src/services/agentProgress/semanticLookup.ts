// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { normalizePathArg, normalizeScope, tokenizeQuery } from "./hashing.ts";
import { SEMANTIC_LOOKUP_TOOLS, type SemanticCallDescriptor } from "./types.ts";

/**
 * Builds a canonical semantic key + scope for lookup/read tools so slightly
 * rephrased or differently punctuated repeats are detected as redundant.
 */
export function describeSemanticLookup(
  toolName: string,
  args: Record<string, unknown>
): SemanticCallDescriptor | null {
  if (!SEMANTIC_LOOKUP_TOOLS.has(toolName)) return null;

  switch (toolName) {
    case "find_symbol": {
      const sym = String(args.symbol || "")
        .trim()
        .toLowerCase()
        .replace(/\(\s*\)\s*;?$/, "")
        .replace(/\s+/g, "");
      const kind = typeof args.kind === "string" ? args.kind.trim().toLowerCase() : "";
      if (!sym) return null;
      return {
        baseKey: `find_symbol:${sym}${kind ? `|kind=${kind}` : ""}`,
        scope: normalizeScope(args.scope, "all"),
      };
    }
    case "search_workspace": {
      const tokens = tokenizeQuery(String(args.query || ""));
      const pathNorm = normalizePathArg(args.path);
      if (tokens.length === 0 && !pathNorm) return null;
      return {
        baseKey: `search_workspace:${tokens.join("+")}${pathNorm ? `|path=${pathNorm}` : ""}`,
        scope: pathNorm ? "workspace" : normalizeScope(args.scope, "workspace"),
      };
    }
    case "find_files": {
      const rawPattern = String(args.pattern || "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\.\//, "")
        .replace(/^[*?]+|[*?]+$/g, "")
        .toLowerCase();
      if (!rawPattern) return null;
      return {
        baseKey: `find_files:${rawPattern}`,
        scope: normalizeScope(args.scope, "all"),
      };
    }
    case "read_file": {
      const pathNorm = normalizePathArg(args.path);
      if (!pathNorm) return null;
      const start = typeof args.start_line === "number" ? args.start_line : 1;
      const end = typeof args.end_line === "number" ? args.end_line : "default";
      return {
        baseKey: `read_file:${pathNorm}@${start}-${end}`,
        scope: "workspace",
      };
    }
    case "list_workspace_files":
      return {
        baseKey: "list_workspace_files",
        scope: "workspace",
      };
    case "list_libraries": {
      const q = String(args.query || "").trim().toLowerCase();
      return {
        baseKey: `list_libraries:${q}`,
        scope: "libraries",
      };
    }
    case "library_info": {
      const name = String(args.name || "").trim().toLowerCase();
      if (!name) return null;
      return {
        baseKey: `library_info:${name}`,
        scope: "libraries",
      };
    }
    case "read_library_header": {
      const lib = String(args.library || "").trim().toLowerCase();
      const pathNorm = normalizePathArg(args.path) || "main";
      if (!lib) return null;
      const start = typeof args.start_line === "number" ? args.start_line : 1;
      const end = typeof args.end_line === "number" ? args.end_line : "default";
      return {
        baseKey: `read_library_header:${lib}:${pathNorm}@${start}-${end}`,
        scope: "libraries",
      };
    }
    case "library_api": {
      const lib = String(args.library || args.name || "").trim().toLowerCase();
      const cls = String(args.class_name || args.class || "").trim().toLowerCase();
      const sym = String(args.symbol || args.query || "").trim().toLowerCase();
      if (!lib) return null;
      return {
        baseKey: `library_api:${lib}|class=${cls}|sym=${sym}`,
        scope: "libraries",
      };
    }
    case "library_examples": {
      const lib = String(args.library || args.name || "").trim().toLowerCase();
      const tokens = tokenizeQuery(String(args.query || args.symbol || ""));
      if (!lib) return null;
      return {
        baseKey: `library_examples:${lib}|q=${tokens.join("+")}`,
        scope: "libraries",
      };
    }
    case "library_migration": {
      const lib = String(args.library || args.name || "").trim().toLowerCase();
      const cls = String(args.class_name || args.class || "").trim().toLowerCase();
      const sym = String(args.symbol || args.removed_symbol || "").trim().toLowerCase();
      const from = String(args.from_version || "").trim().toLowerCase();
      if (!lib) return null;
      return {
        baseKey: `library_migration:${lib}|class=${cls}|sym=${sym}|from=${from}`,
        scope: "libraries",
      };
    }
    case "query_attachment_chunks": {
      const tokens = tokenizeQuery(String(args.query || ""));
      const attId = typeof args.attachment_id === "string" ? args.attachment_id.trim() : "all";
      if (tokens.length === 0) return null;
      return {
        baseKey: `query_attachment_chunks:${attId}:${tokens.join("+")}`,
        scope: "all",
      };
    }
    default:
      return null;
  }
}
