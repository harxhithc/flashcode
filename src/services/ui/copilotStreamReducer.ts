export interface StreamStatsLike {
  phase?: string;
  tokenCount?: number;
  elapsedMs?: number;
  tokensPerSec?: number;
}

export interface StreamableMessageLike {
  id: string;
  text: string;
  reasoningText?: string | undefined;
  streamStats?: StreamStatsLike | undefined;
  isStreaming?: boolean | undefined;
}

export interface AiStreamDeltaPayload {
  delta: string;
  isToolCall: boolean;
  toolName?: string;
  turnStart: boolean;
  phase?: string;
  reasoningDelta?: string;
  tokenCount?: number;
  elapsedMs?: number;
}

export interface AiRetryStatusPayload {
  attempt: number;
  maxRetries: number;
  delayMs: number;
  reason: string;
  providerId?: string;
  model?: string;
}

export interface ThinkParserLike {
  push(chunk: string): { visibleDelta: string; reasoningDelta: string };
  flush(): { visibleDelta: string; reasoningDelta: string };
}

export function formatReasoningStreamNotice(tokenCount?: number, elapsedMs?: number): string {
  if (typeof tokenCount === "number" && tokenCount > 0) {
    const tokPerSec =
      typeof elapsedMs === "number" && elapsedMs > 500
        ? tokenCount / (elapsedMs / 1000)
        : null;
    return tokPerSec
      ? `Reasoning · ${tokenCount} tok (${tokPerSec.toFixed(1)} tok/s)...`
      : `Reasoning · ${tokenCount} tok...`;
  }
  return "Reasoning...";
}

export function noticeForStreamPhase(
  phase?: string,
  tokenCount?: number,
  elapsedMs?: number,
  toolName?: string
): string | null {
  switch (phase) {
    case "resolving_model":
      return "Resolving model...";
    case "queued":
      return "Waiting for local model slot...";
    case "prompt_processing":
      return "Processing prompt...";
    case "reasoning":
      return formatReasoningStreamNotice(tokenCount, elapsedMs);
    case "tool_call":
    case "tool_calling":
      return toolName ? `Preparing ${toolName}...` : "Preparing tool call...";
    case "generating":
      return "Streaming response...";
    default:
      return null;
  }
}

export function formatRetryStatusNotice(
  payload: AiRetryStatusPayload,
  providerLabel?: string
): string {
  const secs = Math.max(1, Math.ceil(payload.delayMs / 1000));
  const prefix = providerLabel ? `${providerLabel}: ` : "";
  return `${prefix}${payload.reason} — retrying in ${secs}s (${payload.attempt}/${payload.maxRetries})...`;
}

export interface StreamReducerResult<TMessage extends StreamableMessageLike> {
  messages: TMessage[];
  streamNotice: string | null;
  clearRetryNotice: boolean;
  resetParser: boolean;
  needsReasoningTurnSeparator: boolean;
}

/**
 * Pure reducer for `ai-stream-delta` events. Separates inline `<think>` blocks
 * via an injected parser, computes phase/tok/s notices, and updates only the
 * currently streaming message.
 */
export function reduceAiStreamDelta<TMessage extends StreamableMessageLike>(
  messages: TMessage[],
  payload: AiStreamDeltaPayload,
  options: {
    thinkParser: ThinkParserLike;
    needsReasoningTurnSeparator: boolean;
    currentStreamNotice: string | null;
  }
): StreamReducerResult<TMessage> {
  if (payload.turnStart) {
    const notice =
      noticeForStreamPhase(
        payload.phase,
        payload.tokenCount,
        payload.elapsedMs,
        payload.toolName
      ) ?? "Thinking...";
    const nextMessages = messages.map((m) =>
      m.isStreaming
        ? {
            ...m,
            text: "",
            ...(payload.phase || typeof payload.elapsedMs === "number"
              ? {
                  streamStats: {
                    ...(m.streamStats || {}),
                    ...(payload.phase ? { phase: payload.phase } : {}),
                    ...(typeof payload.elapsedMs === "number"
                      ? { elapsedMs: payload.elapsedMs }
                      : {}),
                  },
                }
              : {}),
          }
        : m
    );
    return {
      messages: nextMessages,
      streamNotice: notice,
      clearRetryNotice: true,
      resetParser: true,
      needsReasoningTurnSeparator: true,
    };
  }

  if (
    payload.isToolCall ||
    payload.phase === "tool_call" ||
    payload.phase === "tool_calling"
  ) {
    return {
      messages,
      streamNotice: payload.toolName
        ? `Preparing ${payload.toolName}...`
        : "Preparing tool call...",
      clearRetryNotice: true,
      resetParser: false,
      needsReasoningTurnSeparator: options.needsReasoningTurnSeparator,
    };
  }

  const parsed = payload.delta
    ? options.thinkParser.push(payload.delta)
    : { visibleDelta: "", reasoningDelta: "" };
  const reasoningChunk = `${payload.reasoningDelta ?? ""}${parsed.reasoningDelta}`;
  const visibleChunk = parsed.visibleDelta;

  const phaseNotice = noticeForStreamPhase(
    payload.phase,
    payload.tokenCount,
    payload.elapsedMs,
    payload.toolName
  );
  let nextNotice = options.currentStreamNotice;
  if (phaseNotice) {
    nextNotice = phaseNotice;
  } else if (reasoningChunk && !visibleChunk) {
    nextNotice = formatReasoningStreamNotice(payload.tokenCount, payload.elapsedMs);
  } else if (visibleChunk) {
    nextNotice = "Streaming response...";
  }

  const tokensPerSec =
    typeof payload.tokenCount === "number" &&
    payload.tokenCount > 0 &&
    typeof payload.elapsedMs === "number" &&
    payload.elapsedMs > 500
      ? Number((payload.tokenCount / (payload.elapsedMs / 1000)).toFixed(1))
      : undefined;
  const hasStats =
    Boolean(payload.phase) ||
    typeof payload.tokenCount === "number" ||
    typeof payload.elapsedMs === "number" ||
    tokensPerSec !== undefined;

  let nextNeedsSeparator = options.needsReasoningTurnSeparator;
  let nextMessages = messages;

  if (reasoningChunk || visibleChunk || hasStats) {
    const separateTurn = nextNeedsSeparator && Boolean(reasoningChunk);
    if (separateTurn) {
      nextNeedsSeparator = false;
    }
    nextMessages = messages.map((m) => {
      if (!m.isStreaming) return m;
      const nextReasoning = reasoningChunk
        ? `${
            m.reasoningText
              ? separateTurn
                ? `${m.reasoningText}\n\n`
                : m.reasoningText
              : ""
          }${reasoningChunk}`
        : m.reasoningText;
      const nextStats = hasStats
        ? {
            ...(m.streamStats || {}),
            ...(payload.phase ? { phase: payload.phase } : {}),
            ...(typeof payload.tokenCount === "number"
              ? { tokenCount: payload.tokenCount }
              : {}),
            ...(typeof payload.elapsedMs === "number"
              ? { elapsedMs: payload.elapsedMs }
              : {}),
            ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
          }
        : m.streamStats;
      return {
        ...m,
        ...(visibleChunk ? { text: `${m.text}${visibleChunk}` } : {}),
        ...(nextReasoning !== undefined ? { reasoningText: nextReasoning } : {}),
        ...(nextStats ? { streamStats: nextStats } : {}),
      };
    });
  }

  return {
    messages: nextMessages,
    streamNotice: nextNotice,
    clearRetryNotice: true,
    resetParser: false,
    needsReasoningTurnSeparator: nextNeedsSeparator,
  };
}

export function upsertActionInMessages<
  TAction extends { id: string },
  TMessage extends { id: string; actions?: TAction[] | undefined },
>(messages: TMessage[], msgId: string, action: TAction): TMessage[] {
  return messages.map((m) => {
    if (m.id !== msgId) return m;
    const existing = m.actions || [];
    const hasExisting = existing.some((a) => a.id === action.id);
    return {
      ...m,
      actions: hasExisting
        ? existing.map((a) => (a.id === action.id ? action : a))
        : [...existing, action],
    };
  });
}

export function finalizeStreamingErrorMessages<
  TMessage extends {
    id: string;
    role: "user" | "flash";
    text: string;
    isStreaming?: boolean | undefined;
    steps?: ReadonlyArray<unknown> | undefined;
    actions?: ReadonlyArray<unknown> | undefined;
  },
>(messages: TMessage[], errorMsg: TMessage): TMessage[] {
  return [
    ...messages
      .filter(
        (m) =>
          !(
            m.isStreaming &&
            !m.text.trim() &&
            !(m.steps?.length) &&
            !(m.actions?.length)
          )
      )
      .map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
    errorMsg,
  ];
}

export function stopStreamingFlags<
  TMessage extends { isStreaming?: boolean | undefined },
>(messages: TMessage[]): TMessage[] {
  return messages.some((m) => m.isStreaming)
    ? messages.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m))
    : messages;
}

export function mergeLocalCapabilityOverride<TCap extends Record<string, unknown>>(
  baseCapability: TCap | undefined,
  localCaps: Partial<TCap> | null | undefined
): TCap | undefined {
  if (!baseCapability || !localCaps) return baseCapability;
  const out: Record<string, unknown> = { ...baseCapability };
  if (typeof localCaps.contextWindow === "number" && localCaps.contextWindow > 0) {
    out.contextWindow = localCaps.contextWindow;
  }
  for (const key of [
    "supportsVision",
    "smallModelMode",
    "supportsNativeTools",
    "supportsReasoningEffort",
    "supportsThinkingToggle",
  ]) {
    if (typeof localCaps[key] === "boolean") {
      out[key] = localCaps[key];
    }
  }
  if (localCaps.thinkingControlDialect) {
    out.thinkingControlDialect = localCaps.thinkingControlDialect;
  }
  return out as TCap;
}

export function buildTraceEventPayload(
  runId: string,
  ev: Record<string, unknown>
): Record<string, unknown> {
  const eventType = typeof ev.type === "string" ? ev.type : "event";
  const step = typeof ev.stepIndex === "number" ? ev.stepIndex : 0;
  const timestampMs = typeof ev.timestamp === "number" ? ev.timestamp : Date.now();
  const toolName = typeof ev.toolName === "string" ? ev.toolName : undefined;
  const provider = typeof ev.providerName === "string" ? ev.providerName : undefined;
  const model = typeof ev.model === "string" ? ev.model : undefined;
  const durationMs =
    typeof ev.elapsedMs === "number"
      ? ev.elapsedMs
      : typeof ev.totalMs === "number"
        ? ev.totalMs
        : undefined;
  const statusStr = typeof ev.status === "string" ? ev.status : undefined;
  const errorStr = typeof ev.error === "string" && ev.error ? ev.error : undefined;
  const promptTokens = typeof ev.promptTokens === "number" ? ev.promptTokens : undefined;
  const completionTokens =
    typeof ev.completionTokens === "number" ? ev.completionTokens : undefined;
  const cachedTokens = typeof ev.cachedTokens === "number" ? ev.cachedTokens : undefined;
  const cacheCreationTokens =
    typeof ev.cacheCreationTokens === "number" ? ev.cacheCreationTokens : undefined;
  const ttftMs = typeof ev.ttftMs === "number" ? ev.ttftMs : undefined;
  const turnThinkingMode =
    typeof ev.thinkingMode === "string" ? ev.thinkingMode : undefined;
  const tokensPerSecX10 =
    typeof completionTokens === "number" &&
    completionTokens > 0 &&
    typeof durationMs === "number" &&
    durationMs > 0
      ? Math.round((completionTokens / (durationMs / 1000)) * 10)
      : undefined;
  const resultSummary = [statusStr, typeof ev.title === "string" ? ev.title : undefined]
    .filter(Boolean)
    .join(" — ");
  return {
    runId,
    timestampMs,
    step,
    eventType,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(toolName ? { toolName } : {}),
    ...(resultSummary ? { resultSummary } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(errorStr ? { error: errorStr } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(turnThinkingMode ? { thinkingMode: turnThinkingMode } : {}),
    ...(tokensPerSecX10 !== undefined ? { tokensPerSecX10 } : {}),
  };
}
