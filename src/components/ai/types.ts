import {
  SETTINGS_KEYS,
  getJsonSetting,
  getStringSetting,
} from "../../services/settingsStore.ts";
import {
  DEFAULT_INTRO_TEXT,
  createFreshSessionPure,
  dedupeEmptySessionsPure,
  getSavedHistorySessionsPure,
  isSessionArrayLike,
  isSessionEmptyPure,
} from "../../services/ui/copilotSessions.ts";
import type { AgentRunResult, AgentStepRecord } from "../../services/agent/types.ts";
import type { AgentToolMessage, AiTokenUsage } from "../../services/ai.ts";

export interface AgentAction {
  id: string;
  type: "edit_code" | "compile" | "flash";
  status: "idle" | "running" | "success" | "failed";
  label: string;
  filePath?: string | undefined;
  previousCode?: string | undefined;
  appliedCode?: string | undefined;
  elapsed_ms?: number | undefined;
  error?: string | undefined;
}

export interface MessageAttachmentMeta {
  id: string;
  fileName: string;
  kind: "pdf" | "docx" | "text" | "image";
  summary: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "flash";
  text: string;
  reasoningText?: string | undefined;
  streamStats?:
    | {
        phase?: string;
        tokenCount?: number;
        elapsedMs?: number;
        tokensPerSec?: number;
      }
    | undefined;
  attachments?: MessageAttachmentMeta[] | undefined;
  actions?: AgentAction[] | undefined;
  steps?: AgentStepRecord[] | undefined;
  tokenUsage?: AiTokenUsage | undefined;
  checkpointId?: string | undefined;
  checkpointRestored?: boolean | undefined;
  autoSwitchedFrom?: string | undefined;
  providerName?: string | undefined;
  model?: string | undefined;
  isQuotaExceeded?: boolean | undefined;
  isStreaming?: boolean | undefined;
  timestamp?: number | undefined;
}

export interface AgentMessageMeta {
  historyMessages?: AgentToolMessage[] | undefined;
  resumeSummary?: string | undefined;
  runStatus?: AgentRunResult["status"] | undefined;
  providerId?: string | undefined;
  model?: string | undefined;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  agentMessageMeta?: Record<string, AgentMessageMeta> | undefined;
}

export const STORAGE_KEY_SESSIONS = SETTINGS_KEYS.AI_SESSIONS;
export const STORAGE_KEY_ACTIVE = SETTINGS_KEYS.AI_ACTIVE_SESSION;

export const INTRO_MESSAGE: ChatMessage = {
  id: "intro",
  role: "flash",
  text: DEFAULT_INTRO_TEXT,
  timestamp: Date.now(),
};

function isChatSessionArray(val: unknown): val is ChatSession[] {
  return isSessionArrayLike(val);
}

export function isSessionEmpty(
  session: Pick<ChatSession, "messages"> | null | undefined
): boolean {
  return isSessionEmptyPure(session);
}

export function getSavedHistorySessions(sessions: ChatSession[]): ChatSession[] {
  return getSavedHistorySessionsPure(sessions);
}

export function createFreshChatSession(now = Date.now()): ChatSession {
  return createFreshSessionPure(INTRO_MESSAGE, now);
}

export function dedupeEmptySessions(
  sessions: ChatSession[],
  preferredId?: string
): { sessions: ChatSession[]; activeId: string } {
  return dedupeEmptySessionsPure(sessions, createFreshChatSession, preferredId);
}

export function loadInitialSessions(): { sessions: ChatSession[]; activeId: string } {
  const parsed = getJsonSetting<ChatSession[]>(STORAGE_KEY_SESSIONS, isChatSessionArray, []);
  if (parsed.length > 0) {
    const savedActive = getStringSetting(STORAGE_KEY_ACTIVE, "");
    return dedupeEmptySessions(parsed, savedActive);
  }

  const defaultSession = createFreshChatSession();
  return { sessions: [defaultSession], activeId: defaultSession.id };
}

export function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return "Recently";
  const diff = Date.now() - timestamp;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
