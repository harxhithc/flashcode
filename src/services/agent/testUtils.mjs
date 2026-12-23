// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { runAutonomousAgentLoop } from "./loop/index.ts";

/**
 * Runs `runAutonomousAgentLoop` with Tauri runtime enabled by default and a
 * fresh AbortController when none is passed.
 */
export function runLoopWithDefaults(params, deps = {}) {
  const controller = new AbortController();
  return runAutonomousAgentLoop(
    {
      sketchDir: "/tmp/sketch",
      activeFileName: "sketch.ino",
      fqbn: "esp32:esp32:esp32",
      autonomyMode: "auto",
      signal: controller.signal,
      ...params,
    },
    {
      isTauriRuntime: () => true,
      createCheckpoint: async () => null,
      loadCompileState: async () => null,
      buildRepairContext: async () => null,
      ...deps,
    }
  );
}

/**
 * Creates a fake tool runner that returns canned responses per tool name or
 * delegates to a callback.
 */
export function createToolResult(toolName, output = {}, overrides = {}) {
  return {
    toolName,
    success: true,
    output,
    elapsedMs: 1,
    ...overrides,
  };
}
