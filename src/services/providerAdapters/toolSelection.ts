// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { ModelCapabilityProfile } from "./types.ts";

const CORE_PRIORITY_TOOLS = [
  "read_file",
  "find_files",
  "find_symbol",
  "library_api",
  "apply_patch",
  "compile_active_sketch",
  "search_and_install_library",
  "get_compile_diagnostics",
  "library_migration",
  "propose_file_edit",
] as const;

export function selectCompatibleToolsForCapability(
  allowedTools: string[] | undefined,
  capability: ModelCapabilityProfile
): string[] | undefined {
  if (!capability.supportsNativeTools || capability.maxTools <= 0) {
    return undefined;
  }
  if (!allowedTools) return undefined;
  if (allowedTools.length <= capability.maxTools) {
    return allowedTools;
  }
  const corePriorityIndex = new Map<string, number>(
    CORE_PRIORITY_TOOLS.map((name, idx) => [name, idx])
  );
  const prioritized = allowedTools
    .filter((name) => corePriorityIndex.has(name))
    .sort((a, b) => (corePriorityIndex.get(a) ?? 99) - (corePriorityIndex.get(b) ?? 99));
  const rest = allowedTools.filter((name) => !corePriorityIndex.has(name));
  return [...prioritized, ...rest].slice(0, capability.maxTools);
}
