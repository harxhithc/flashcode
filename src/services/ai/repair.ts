import { invokeCommand } from "../ipc.ts";
import { getErrorMessage, isTauri } from "../utils.ts";
import { raceWithAbortSignal, withCancelKey } from "./providerChat/retry.ts";
import type {
  CompileStateSnapshot,
  RepairContext,
  ToolExecutionResult,
} from "./types.ts";

export async function buildRepairContext(
  sketchDir: string,
  fqbn: string | null | undefined,
  rawLogs: string,
  maxTokens?: number
): Promise<RepairContext | null> {
  if (!isTauri() || !sketchDir.trim()) {
    return null;
  }
  try {
    return await invokeCommand<RepairContext>("build_repair_context", {
      sketchDir,
      fqbn: fqbn || null,
      rawLogs,
      ...(typeof maxTokens === "number" && Number.isFinite(maxTokens)
        ? { maxTokens: Math.round(maxTokens) }
        : {}),
    });
  } catch {
    return null;
  }
}

export async function getLastCompileState(
  sketchDir: string
): Promise<CompileStateSnapshot | null> {
  if (!isTauri() || !sketchDir.trim()) {
    return null;
  }
  try {
    return await invokeCommand<CompileStateSnapshot | null>("get_last_compile_state", {
      sketchDir,
    });
  } catch {
    return null;
  }
}

export async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  sketchDir: string,
  fqbn?: string | null,
  signal?: AbortSignal
): Promise<ToolExecutionResult> {
  if (!isTauri()) {
    return {
      toolName,
      success: false,
      output: {},
      error: "Native workspace tools require the FlashCode Desktop (Tauri) runtime.",
      elapsedMs: 0,
    };
  }
  if (signal?.aborted) {
    return {
      toolName,
      success: false,
      output: {},
      error: "Tool execution cancelled by user.",
      elapsedMs: 0,
    };
  }
  const started = performance.now();
  try {
    return await withCancelKey(
      signal,
      (key) => invokeCommand("cancel_agent_request", { cancelKey: key }),
      async (cancelKey) => {
        const invokePromise = invokeCommand<ToolExecutionResult>("execute_agent_tool", {
          toolName,
          argsJson: JSON.stringify(args || {}),
          sketchDir,
          fqbn: fqbn || null,
          ...(cancelKey ? { cancelKey } : {}),
        });
        return await raceWithAbortSignal(invokePromise, signal);
      }
    );
  } catch (err: unknown) {
    return {
      toolName,
      success: false,
      output: {},
      error: signal?.aborted ? "Tool execution cancelled by user." : getErrorMessage(err),
      elapsedMs: Math.round(performance.now() - started),
    };
  }
}
