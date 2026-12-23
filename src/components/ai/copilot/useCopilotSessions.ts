import { createEffect, createSignal } from "solid-js";
import {
  INTRO_MESSAGE,
  STORAGE_KEY_ACTIVE,
  STORAGE_KEY_SESSIONS,
  createFreshChatSession,
  getSavedHistorySessions,
  isSessionEmpty,
  loadInitialSessions,
  type AgentMessageMeta,
  type ChatMessage,
  type ChatSession,
} from "../types";
import { setJsonSetting, setStringSetting } from "../../../services/settingsStore";
import {
  deriveSessionTitlePure,
  filterSessionsPure,
  resolveCreateNewChat,
  resolveDeleteSession,
  resolveSwitchSession,
} from "../../../services/ui/copilotSessions";

export interface UseCopilotSessionsOptions {
  compactMeta: (
    metaMap: Record<string, AgentMessageMeta>,
    msgs: ChatMessage[]
  ) => Record<string, AgentMessageMeta>;
  onClearAttachments: () => void;
  onSwitchToChat: () => void;
  onResetScrollAndFocus: () => void;
}

export function useCopilotSessions(options: UseCopilotSessionsOptions) {
  const initialData = loadInitialSessions();
  const [sessions, setSessions] = createSignal<ChatSession[]>(initialData.sessions);
  const [currentSessionId, setCurrentSessionId] = createSignal<string>(initialData.activeId);
  const [historySearch, setHistorySearch] = createSignal<string>("");

  const activeSession = () => sessions().find((s) => s.id === currentSessionId()) || sessions()[0];
  const [chatMessages, setChatMessages] = createSignal<ChatMessage[]>(
    activeSession()?.messages || [INTRO_MESSAGE]
  );
  const [agentMessageMeta, setAgentMessageMeta] = createSignal<Record<string, AgentMessageMeta>>(
    activeSession()?.agentMessageMeta || {}
  );
  const [switchPickerMsgId, setSwitchPickerMsgId] = createSignal<string | null>(null);

  // Automatically synchronize active session messages and Continue metadata to persistent storage
  createEffect(() => {
    const msgs = chatMessages();
    const meta = options.compactMeta(agentMessageMeta(), msgs);
    const currId = currentSessionId();
    setSessions((prev) => {
      const updated = prev.map((s) => {
        if (s.id === currId) {
          return {
            ...s,
            updatedAt: Date.now(),
            messages: msgs,
            ...(Object.keys(meta).length > 0 ? { agentMessageMeta: meta } : {}),
          };
        }
        return s;
      });
      setJsonSetting(STORAGE_KEY_SESSIONS, updated);
      setStringSetting(STORAGE_KEY_ACTIVE, currId);
      return updated;
    });
  });

  const isCurrentSessionEmpty = () => isSessionEmpty({ messages: chatMessages() });

  const handleCreateNewChat = () => {
    const plan = resolveCreateNewChat(
      sessions(),
      currentSessionId(),
      chatMessages(),
      () => createFreshChatSession()
    );
    if (plan.kind === "stay") {
      if (plan.shouldPersistImmediately) {
        setSessions(plan.sessions);
        setCurrentSessionId(plan.activeId);
        setJsonSetting(STORAGE_KEY_SESSIONS, plan.sessions);
        setStringSetting(STORAGE_KEY_ACTIVE, plan.activeId);
      }
      setSwitchPickerMsgId(null);
      options.onSwitchToChat();
      options.onResetScrollAndFocus();
      return;
    }

    const target = plan.targetSession!;
    setSessions(plan.sessions);
    setCurrentSessionId(plan.activeId);
    setChatMessages(
      plan.kind === "reuse" ? target.messages || [INTRO_MESSAGE] : target.messages
    );
    setAgentMessageMeta(plan.kind === "reuse" ? target.agentMessageMeta || {} : {});
    setSwitchPickerMsgId(null);
    options.onSwitchToChat();
    options.onClearAttachments();
    options.onResetScrollAndFocus();
  };

  const handleSwitchSession = (sessionId: string) => {
    const resolved = resolveSwitchSession(sessions(), sessionId);
    if (!resolved) return;
    if (sessionId !== currentSessionId()) {
      options.onClearAttachments();
    }
    if (resolved.sessions !== sessions()) {
      setSessions(resolved.sessions);
    }
    setCurrentSessionId(sessionId);
    setChatMessages(resolved.target.messages || [INTRO_MESSAGE]);
    setAgentMessageMeta(resolved.target.agentMessageMeta || {});
    setSwitchPickerMsgId(null);
    options.onSwitchToChat();
    options.onResetScrollAndFocus();
  };

  const handleDeleteSession = (sessionId: string) => {
    setSessions((prev) => {
      const resolved = resolveDeleteSession(prev, currentSessionId(), sessionId, () =>
        createFreshChatSession()
      );
      if (resolved.switchedActive) {
        options.onClearAttachments();
        setCurrentSessionId(resolved.nextActiveId);
        setChatMessages(resolved.nextActiveSession.messages || [INTRO_MESSAGE]);
        setAgentMessageMeta(resolved.nextActiveSession.agentMessageMeta || {});
        setSwitchPickerMsgId(null);
      }
      setJsonSetting(STORAGE_KEY_SESSIONS, resolved.sessions);
      setStringSetting(STORAGE_KEY_ACTIVE, resolved.nextActiveId);
      return resolved.sessions;
    });
  };

  const handleClearAllHistory = () => {
    const freshSession = createFreshChatSession();
    setSessions([freshSession]);
    setCurrentSessionId(freshSession.id);
    setChatMessages(freshSession.messages);
    setAgentMessageMeta({});
    setSwitchPickerMsgId(null);
    options.onSwitchToChat();
    setJsonSetting(STORAGE_KEY_SESSIONS, [freshSession]);
    setStringSetting(STORAGE_KEY_ACTIVE, freshSession.id);
    options.onClearAttachments();
  };

  const maybeDeriveTitle = (prompt: string) => {
    const currSess = activeSession();
    if (
      currSess &&
      (currSess.title === "New Chat" || currSess.messages.filter((m) => m.role === "user").length === 0)
    ) {
      const derived = deriveSessionTitlePure(prompt);
      setSessions((prev) =>
        prev.map((s) => (s.id === currentSessionId() ? { ...s, title: derived } : s))
      );
    }
  };

  const savedSessions = () => getSavedHistorySessions(sessions());
  const filteredSessions = () => filterSessionsPure(sessions(), historySearch());

  return {
    sessions,
    currentSessionId,
    historySearch,
    setHistorySearch,
    activeSession,
    chatMessages,
    setChatMessages,
    agentMessageMeta,
    setAgentMessageMeta,
    switchPickerMsgId,
    setSwitchPickerMsgId,
    isCurrentSessionEmpty,
    savedSessions,
    filteredSessions,
    handleCreateNewChat,
    handleSwitchSession,
    handleDeleteSession,
    handleClearAllHistory,
    maybeDeriveTitle,
  };
}
