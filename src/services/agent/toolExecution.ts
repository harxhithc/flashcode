// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import type { ToolExecutionResult } from "../ai.ts";

export type GuardedToolResult = ToolExecutionResult & {
  aborted?: boolean;
  timedOut?: boolean;
};

export async function executeToolWithGuard(
  runTool: (
    toolName: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ) => Promise<ToolExecutionResult>,
  toolName: string,
  args: Record<string, unknown>,
  parentSignal: AbortSignal,
  timeoutMs: number
): Promise<GuardedToolResult> {
  const started = Date.now();
  if (parentSignal.aborted) {
    return {
      toolName,
      success: false,
      output: {},
      error: "Tool execution cancelled.",
      elapsedMs: 0,
      aborted: true,
    };
  }

  const toolController = new AbortController();
  let timedOut = false;
  let aborted = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const racePromise = new Promise<GuardedToolResult>((resolve) => {
    onParentAbort = () => {
      aborted = true;
      toolController.abort();
      resolve({
        toolName,
        success: false,
        output: {},
        error: "Tool execution cancelled by user.",
        elapsedMs: Date.now() - started,
        aborted: true,
      });
    };
    parentSignal.addEventListener("abort", onParentAbort, { once: true });

    timerId = setTimeout(() => {
      timedOut = true;
      toolController.abort();
      resolve({
        toolName,
        success: false,
        output: {},
        error: `Tool '${toolName}' timed out after ${timeoutMs}ms.`,
        elapsedMs: Date.now() - started,
        timedOut: true,
      });
    }, timeoutMs);
  });

  try {
    const executionPromise = Promise.resolve()
      .then(() => runTool(toolName, args, toolController.signal))
      .then((res): GuardedToolResult => {
        if (aborted || parentSignal.aborted) {
          return {
            ...res,
            success: false,
            error: "Tool execution cancelled by user.",
            aborted: true,
          };
        }
        if (timedOut) {
          return {
            ...res,
            success: false,
            error: `Tool '${toolName}' timed out after ${timeoutMs}ms.`,
            timedOut: true,
          };
        }
        return res;
      })
      .catch((err: unknown): GuardedToolResult => {
        if (aborted || parentSignal.aborted) {
          return {
            toolName,
            success: false,
            output: {},
            error: "Tool execution cancelled by user.",
            elapsedMs: Date.now() - started,
            aborted: true,
          };
        }
        if (timedOut) {
          return {
            toolName,
            success: false,
            output: {},
            error: `Tool '${toolName}' timed out after ${timeoutMs}ms.`,
            elapsedMs: Date.now() - started,
            timedOut: true,
          };
        }
        return {
          toolName,
          success: false,
          output: {},
          error: err instanceof Error ? err.message : String(err),
          elapsedMs: Date.now() - started,
        };
      });

    return await Promise.race([executionPromise, racePromise]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
    if (onParentAbort) parentSignal.removeEventListener("abort", onParentAbort);
  }
}
