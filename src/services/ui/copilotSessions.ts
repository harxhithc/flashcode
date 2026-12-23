export interface MinimalChatMessage {
  id: string;
  role: "user" | "flash";
  text: string;
  timestamp?: number | undefined;
}

export interface MinimalChatSession<TMessage extends MinimalChatMessage = MinimalChatMessage> {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: TMessage[];
}

export const DEFAULT_INTRO_TEXT =
  "Hi, I'm **Flash**! I'm your embedded systems AI Agent.\n\nI can write firmware, modify your opened sketch directly in the editor, and trigger fast compiles or USB uploads on command.";

export function isSessionArrayLike(val: unknown): val is MinimalChatSession[] {
  return (
    Array.isArray(val) &&
    val.every(
      (s) =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as { id?: unknown }).id === "string" &&
        Array.isArray((s as { messages?: unknown }).messages)
    )
  );
}

export function isSessionEmptyPure(
  session: { messages?: ReadonlyArray<{ id: string }> } | null | undefined
): boolean {
  const msgs = session?.messages || [];
  return !msgs.some((m) => m.id !== "intro");
}

export function getSavedHistorySessionsPure<TSession extends { messages: ReadonlyArray<{ id: string }> }>(
  sessions: TSession[]
): TSession[] {
  return sessions.filter((s) => !isSessionEmptyPure(s));
}

export function createFreshSessionPure<TMessage extends MinimalChatMessage>(
  introMessage: TMessage,
  now = Date.now()
): MinimalChatSession<TMessage> {
  return {
    id: `sess_${now}`,
    title: "New Chat",
    createdAt: now,
    updatedAt: now,
    messages: [{ ...introMessage, timestamp: now }],
  };
}

export function dedupeEmptySessionsPure<
  TSession extends { id: string; messages: ReadonlyArray<{ id: string }> },
>(
  sessions: TSession[],
  makeFresh: () => TSession,
  preferredId?: string
): { sessions: TSession[]; activeId: string } {
  const nonEmpty = sessions.filter((s) => !isSessionEmptyPure(s));
  const emptyList = sessions.filter((s) => isSessionEmptyPure(s));
  const keptEmpty =
    (preferredId ? emptyList.find((s) => s.id === preferredId) : undefined) ??
    emptyList[0];

  const deduped: TSession[] = [];
  let keptEmptyInserted = false;
  for (const s of sessions) {
    if (!isSessionEmptyPure(s)) {
      deduped.push(s);
    } else if (keptEmpty && s.id === keptEmpty.id && !keptEmptyInserted) {
      keptEmptyInserted = true;
      deduped.push(s);
    }
  }

  if (deduped.length === 0) {
    const fresh = makeFresh();
    return { sessions: [fresh], activeId: fresh.id };
  }

  const hasPreferred = preferredId ? deduped.some((s) => s.id === preferredId) : false;
  const activeId = hasPreferred ? preferredId! : (deduped[0]?.id ?? nonEmpty[0]?.id ?? "");
  return { sessions: deduped, activeId };
}

export function deriveSessionTitlePure(prompt: string): string {
  const clean = prompt
    .replace(/^[\s#*`_~>-]+/, "")
    .replace(/\n.*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Chat Session";
  const capped = clean.length > 34 ? clean.slice(0, 34).trim() + "..." : clean;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

export function filterSessionsPure<
  TSession extends { title: string; messages: ReadonlyArray<{ text: string }> },
>(sessions: TSession[], query: string): TSession[] {
  const q = query.trim().toLowerCase();
  const list = getSavedHistorySessionsPure(
    sessions as Array<TSession & { messages: ReadonlyArray<{ id: string; text: string }> }>
  ) as TSession[];
  if (!q) return list;
  return list.filter(
    (s) =>
      s.title.toLowerCase().includes(q) ||
      (s.messages || []).some((m) => m.text.toLowerCase().includes(q))
  );
}

export function resolveCreateNewChat<
  TSession extends { id: string; messages: ReadonlyArray<{ id: string }> },
>(
  sessions: TSession[],
  currentSessionId: string,
  currentMessages: ReadonlyArray<{ id: string }>,
  makeFresh: () => TSession
): {
  kind: "stay" | "reuse" | "create";
  sessions: TSession[];
  activeId: string;
  shouldPersistImmediately: boolean;
  targetSession: TSession | null;
} {
  if (isSessionEmptyPure({ messages: currentMessages })) {
    const cleaned = dedupeEmptySessionsPure(sessions, makeFresh, currentSessionId);
    const changed = cleaned.sessions.length !== sessions.length;
    return {
      kind: "stay",
      sessions: changed ? cleaned.sessions : sessions,
      activeId: changed ? cleaned.activeId : currentSessionId,
      shouldPersistImmediately: changed,
      targetSession: null,
    };
  }

  const existingEmpty = sessions.find((s) => isSessionEmptyPure(s));
  if (existingEmpty) {
    const cleaned = dedupeEmptySessionsPure(sessions, makeFresh, existingEmpty.id);
    const ordered = [
      existingEmpty,
      ...cleaned.sessions.filter((s) => s.id !== existingEmpty.id),
    ];
    return {
      kind: "reuse",
      sessions: ordered,
      activeId: existingEmpty.id,
      shouldPersistImmediately: false,
      targetSession: existingEmpty,
    };
  }

  const fresh = makeFresh();
  return {
    kind: "create",
    sessions: [fresh, ...sessions.filter((s) => !isSessionEmptyPure(s))],
    activeId: fresh.id,
    shouldPersistImmediately: false,
    targetSession: fresh,
  };
}

export function resolveDeleteSession<
  TSession extends { id: string; messages: ReadonlyArray<{ id: string }> },
>(
  sessions: TSession[],
  currentSessionId: string,
  deleteSessionId: string,
  makeFresh: () => TSession
): {
  sessions: TSession[];
  nextActiveId: string;
  switchedActive: boolean;
  nextActiveSession: TSession;
} {
  const remaining = sessions.filter((s) => s.id !== deleteSessionId);
  if (remaining.length === 0) {
    const fresh = makeFresh();
    return {
      sessions: [fresh],
      nextActiveId: fresh.id,
      switchedActive: true,
      nextActiveSession: fresh,
    };
  }

  if (currentSessionId === deleteSessionId) {
    const nextActive = remaining[0]!;
    return {
      sessions: remaining,
      nextActiveId: nextActive.id,
      switchedActive: true,
      nextActiveSession: nextActive,
    };
  }

  const existing = remaining.find((s) => s.id === currentSessionId) ?? remaining[0]!;
  return {
    sessions: remaining,
    nextActiveId: currentSessionId,
    switchedActive: false,
    nextActiveSession: existing,
  };
}

export function resolveSwitchSession<
  TSession extends { id: string; messages: ReadonlyArray<{ id: string }> },
>(
  sessions: TSession[],
  targetSessionId: string
): { sessions: TSession[]; target: TSession } | null {
  const target = sessions.find((s) => s.id === targetSessionId);
  if (!target) return null;
  const nextSessions = isSessionEmptyPure(target)
    ? sessions
    : sessions.filter((s) => s.id === targetSessionId || !isSessionEmptyPure(s));
  return { sessions: nextSessions, target };
}

export function serializeSessionsRoundTrip<TSession>(sessions: TSession[]): TSession[] {
  return JSON.parse(JSON.stringify(sessions)) as TSession[];
}
