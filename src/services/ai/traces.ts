import { invokeCommand } from "../ipc.ts";
import { logger } from "../logger.ts";
import { isTauri } from "../utils.ts";
import type { AgentTraceEvent, AgentTraceSummary } from "./types.ts";

export type { AgentTraceEvent, AgentTraceSummary };

/** Appends an agent trace event to the native store when running inside Tauri. */
export async function appendAgentTraceEvent(
  sketchDir: string,
  event: AgentTraceEvent
): Promise<void> {
  if (!isTauri() || !sketchDir.trim()) return;
  try {
    await invokeCommand<void>("append_agent_trace_event", { sketchDir, event });
  } catch (err: unknown) {
    logger.warn("ai", "appendAgentTraceEvent failed", err);
  }
}

/** Lists stored agent trace summaries when running inside Tauri, or [] outside Tauri. */
export async function listAgentTraces(
  sketchDir: string,
  limit?: number
): Promise<AgentTraceSummary[]> {
  if (!isTauri() || !sketchDir.trim()) return [];
  try {
    const res = await invokeCommand<AgentTraceSummary[]>("list_agent_traces", {
      sketchDir,
      limit: limit ?? 50,
    });
    return Array.isArray(res) ? res : [];
  } catch (err: unknown) {
    logger.warn("ai", "listAgentTraces failed", err);
    return [];
  }
}

/** Reads all trace events for a given runId when running inside Tauri, or [] outside Tauri. */
export async function readAgentTrace(
  sketchDir: string,
  runId: string
): Promise<AgentTraceEvent[]> {
  if (!isTauri() || !sketchDir.trim() || !runId.trim()) return [];
  try {
    const res = await invokeCommand<AgentTraceEvent[]>("read_agent_trace", {
      sketchDir,
      runId,
    });
    return Array.isArray(res) ? res : [];
  } catch (err: unknown) {
    logger.warn("ai", "readAgentTrace failed", err);
    return [];
  }
}
