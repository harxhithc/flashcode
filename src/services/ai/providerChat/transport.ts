import type { AIProviderOptions } from "../../aiConfigStore.ts";
import {
  RETRY_BACKOFF_MS,
  isRetryableAiError,
  parseRetryAfterHeaderMs,
} from "../../aiRetryHelper.ts";
import { formatDirectProviderPayload } from "../../attachments/payload.ts";
import { invokeCommand } from "../../ipc.ts";
import { getErrorMessage, isTauri } from "../../utils.ts";
import { buildProviderRequestExtras } from "../providerExtras.ts";
import type { AiChatPayloadMessage, AiThinkingMode } from "../types.ts";
import { raceWithAbortSignal, sleepWithAbort, withCancelKey } from "./retry.ts";

export async function invokeSingleProviderChat(
  providerId: string,
  baseUrl: string,
  model: string,
  keys: string[],
  messages: AiChatPayloadMessage[],
  signal?: AbortSignal,
  options?: {
    maxTokens?: number | undefined;
    temperature?: number | undefined;
    thinkingMode?: AiThinkingMode | undefined;
    providerOptions?: AIProviderOptions | undefined;
  }
): Promise<{ ok: true; reply: string; model: string } | { ok: false; error: string }> {
  if (signal?.aborted) {
    return { ok: false, error: "Aborted by user." };
  }

  const maxTokens = options?.maxTokens ?? 4096;
  const temperature = options?.temperature ?? 0.3;
  const extras = buildProviderRequestExtras(providerId, baseUrl, options?.providerOptions);

  if (isTauri()) {
    try {
      const res = await withCancelKey(
        signal,
        (key) => invokeCommand("cancel_agent_request", { cancelKey: key }),
        (cancelKey) =>
          raceWithAbortSignal(
            invokeCommand<{ reply: string; model: string }>("ai_chat_request", {
              req: {
                providerId,
                baseUrl,
                model,
                apiKey: null,
                messages,
                temperature,
                maxTokens,
                ...(cancelKey ? { cancelKey } : {}),
                ...(options?.thinkingMode ? { thinkingMode: options.thinkingMode } : {}),
                ...(extras.fallbackModels ? { fallbackModels: extras.fallbackModels } : {}),
                ...(extras.openrouterProvider
                  ? { openrouterProvider: extras.openrouterProvider }
                  : {}),
                ...(extras.providerHeaders ? { providerHeaders: extras.providerHeaders } : {}),
              },
            }),
            signal
          )
      );
      return { ok: true, reply: res.reply, model: res.model || model };
    } catch (err: unknown) {
      return { ok: false, error: getErrorMessage(err) };
    }
  }

  let keyIdx = 0;
  let lastError = "Connection failed.";

  for (let attempt = 0; attempt <= RETRY_BACKOFF_MS.length; attempt++) {
    const activeKey = keys.length > 0 ? keys[keyIdx % keys.length] : undefined;
    const formatted = formatDirectProviderPayload(
      providerId,
      baseUrl,
      model,
      messages,
      temperature,
      maxTokens,
      {
        ...(options?.thinkingMode ? { thinkingMode: options.thinkingMode } : {}),
        ...(extras.fallbackModels ? { fallbackModels: extras.fallbackModels } : {}),
        ...(extras.openrouterProvider
          ? {
              openrouterProvider: {
                ...(extras.openrouterProvider.sort
                  ? { sort: extras.openrouterProvider.sort }
                  : {}),
                ...(extras.openrouterProvider.allowFallbacks === false
                  ? { allow_fallbacks: false }
                  : {}),
                ...(extras.openrouterProvider.dataCollection
                  ? { data_collection: extras.openrouterProvider.dataCollection }
                  : {}),
                ...(extras.openrouterProvider.zdr === true ? { zdr: true } : {}),
                ...(extras.openrouterProvider.order?.length
                  ? { order: extras.openrouterProvider.order }
                  : {}),
                ...(extras.openrouterProvider.ignore?.length
                  ? { ignore: extras.openrouterProvider.ignore }
                  : {}),
              },
            }
          : {}),
      }
    );
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (activeKey) {
      if (formatted.isAnthropic) {
        headers["x-api-key"] = activeKey;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers["Authorization"] = `Bearer ${activeKey}`;
      }
    }
    if (extras.providerHeaders) {
      if (extras.providerHeaders.httpReferer) {
        headers["HTTP-Referer"] = extras.providerHeaders.httpReferer;
      }
      if (extras.providerHeaders.xTitle) {
        headers["X-Title"] = extras.providerHeaders.xTitle;
      }
    }

    let retryDelayMs: number | null = null;
    try {
      const response = await fetch(formatted.url, {
        method: "POST",
        headers,
        body: JSON.stringify(formatted.body),
        ...(signal ? { signal } : {}),
      });

      if (response.ok) {
        const result = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          content?: Array<{ text?: string }>;
          message?: { content?: string };
        };
        const reply = formatted.isAnthropic
          ? result.content?.[0]?.text || "No response received."
          : formatted.isOllama
            ? result.message?.content || "No response received."
            : result.choices?.[0]?.message?.content || "No response received.";
        return { ok: true, reply, model };
      }

      const errText = await response.text();
      lastError = `HTTP ${response.status}: ${errText.substring(0, 150)}`;
      if (response.status === 429 && keys.length > 1) {
        keyIdx++;
      }
      if (!isRetryableAiError(lastError, response.status) || attempt >= RETRY_BACKOFF_MS.length) {
        return { ok: false, error: lastError };
      }
      retryDelayMs =
        parseRetryAfterHeaderMs(response.headers.get("retry-after")) ??
        RETRY_BACKOFF_MS[attempt] ??
        3500;
    } catch (err: unknown) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return { ok: false, error: "Aborted by user." };
      }
      lastError = getErrorMessage(err);
      if (!isRetryableAiError(lastError) || attempt >= RETRY_BACKOFF_MS.length) {
        return { ok: false, error: lastError };
      }
      retryDelayMs = RETRY_BACKOFF_MS[attempt] ?? 3500;
    }

    try {
      await sleepWithAbort(retryDelayMs, signal);
    } catch {
      return { ok: false, error: "Aborted by user." };
    }
  }

  return { ok: false, error: lastError };
}
