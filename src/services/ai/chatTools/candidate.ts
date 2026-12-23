import { fitMessagesToRequestBudget } from "../../agent/budget.ts";
import type { LocalStoredProvider } from "../../aiConfigStore.ts";
import {
  isQuotaExhaustedError,
  isRequestTooLargeError,
  isRetryableAiError,
} from "../../aiRetryHelper.ts";
import { invokeCommand } from "../../ipc.ts";
import type { ModelCapabilityProfile } from "../../providerAdapters/types.ts";
import { isLocalAiEndpoint } from "../../aiRetryHelper.ts";
import { validateChatPayloadBeforeSend } from "../../providerAdapters/validation.ts";
import { getErrorMessage } from "../../utils.ts";
import { raceWithAbortSignal, withCancelKey } from "../providerChat/retry.ts";
import type { OpenRouterRequestExtras } from "../providerExtras.ts";
import type {
  AgentToolMessage,
  AiThinkingMode,
  AiTokenUsage,
  AiToolCall,
  AiToolChatResult,
} from "../types.ts";

export type CandidateAttemptOutcome =
  | { kind: "return"; result: AiToolChatResult }
  | { kind: "failover"; error: string };

export async function executeCandidateToolRequest(params: {
  candidate: LocalStoredProvider;
  primaryName: string;
  baseUrl: string;
  model: string;
  capability: ModelCapabilityProfile;
  temperature: number;
  extras: OpenRouterRequestExtras;
  enableToolsForTurn: boolean;
  adaptedAllowedTools: string[] | undefined;
  initialMessages: AgentToolMessage[];
  initialMaxTokens: number;
  isBackupCandidate: boolean;
  signal?: AbortSignal | undefined;
  reasoningEffort?: "low" | "medium" | "high" | undefined;
  thinkingMode?: AiThinkingMode | undefined;
}): Promise<CandidateAttemptOutcome> {
  const { candidate, baseUrl, model, capability, extras, signal } = params;
  let attemptMessages = params.initialMessages;
  let attemptMaxTokens = params.initialMaxTokens;
  let lastError = "AI request failed.";

  return await withCancelKey(
    signal,
    (key) => invokeCommand("cancel_agent_request", { cancelKey: key }),
    async (cancelKey) => {
      let budgetScale = 1;
      for (let requestAttempt = 0; requestAttempt <= 2; requestAttempt++) {
      try {
        const effectiveThinkingMode: AiThinkingMode | undefined =
          capability.supportsThinkingToggle
            ? (params.thinkingMode ??
              (params.reasoningEffort ? params.reasoningEffort : undefined))
            : undefined;
        const invokePromise = invokeCommand<{
          reply: string;
          model: string;
          toolCalls?: AiToolCall[];
          usage?: AiTokenUsage;
          ttftMs?: number;
          totalMs?: number;
        }>("ai_chat_request", {
          req: {
            providerId: candidate.id,
            baseUrl,
            model,
            apiKey: null,
            messages: attemptMessages,
            temperature: params.temperature,
            maxTokens: attemptMaxTokens,
            enableTools: params.enableToolsForTurn,
            ...(cancelKey ? { cancelKey } : {}),
            ...(params.enableToolsForTurn && params.adaptedAllowedTools
              ? { allowedTools: params.adaptedAllowedTools }
              : {}),
            ...(capability.supportsReasoningEffort &&
            params.reasoningEffort &&
            effectiveThinkingMode !== "off"
              ? { reasoningEffort: params.reasoningEffort }
              : {}),
            ...(effectiveThinkingMode ? { thinkingMode: effectiveThinkingMode } : {}),
            ...(extras.fallbackModels ? { fallbackModels: extras.fallbackModels } : {}),
            ...(extras.openrouterProvider
              ? { openrouterProvider: extras.openrouterProvider }
              : {}),
            ...(extras.providerHeaders ? { providerHeaders: extras.providerHeaders } : {}),
          },
        });

        const res = await raceWithAbortSignal(invokePromise, signal);
        return {
          kind: "return",
          result: {
            ok: true,
            reply: res.reply || "",
            toolCalls: res.toolCalls,
            providerName: candidate.name,
            providerId: candidate.id,
            model: res.model || model,
            ...(params.isBackupCandidate ? { autoSwitchedFrom: params.primaryName } : {}),
            ...(res.usage ? { usage: res.usage } : {}),
            ...(typeof res.ttftMs === "number" ? { ttftMs: res.ttftMs } : {}),
            ...(typeof res.totalMs === "number" ? { totalMs: res.totalMs } : {}),
          },
        };
      } catch (err: unknown) {
        const msg = getErrorMessage(err);
        lastError = msg;
        if (signal?.aborted) {
          return {
            kind: "return",
            result: { ok: false, error: "Aborted by user.", providerName: candidate.name, model },
          };
        }

        // Oversized/TPM payload (HTTP 413): compact history and shrink maxTokens,
        // then retry the same provider before failing over or aborting the run.
        if (isRequestTooLargeError(msg) && requestAttempt < 2) {
          const nextScale = Math.max(0.35, budgetScale * 0.82);
          const retryFit = fitMessagesToRequestBudget({
            capability,
            messages: attemptMessages,
            maxTokens: Math.max(256, Math.floor(attemptMaxTokens * 0.7)),
            enableTools: params.enableToolsForTurn,
            allowedTools: params.adaptedAllowedTools,
            budgetScale: nextScale,
            forceCompact: true,
          });
          if (
            retryFit.messages === attemptMessages &&
            retryFit.maxTokens === attemptMaxTokens
          ) {
            break;
          }
          const retryValidation = validateChatPayloadBeforeSend({
            providerId: candidate.id,
            baseUrl,
            model,
            messages: retryFit.messages,
            maxTokens: retryFit.maxTokens,
            enableTools: params.enableToolsForTurn,
            allowedTools: params.adaptedAllowedTools,
          });
          if (!retryValidation.ok) {
            lastError = retryValidation.error;
            break;
          }
          attemptMessages = retryFit.messages;
          attemptMaxTokens = retryFit.maxTokens;
          budgetScale = nextScale;
          continue;
        }

        // If an explicitly selected local runtime timed out while processing a prompt,
        // surface that clear local timeout rather than silently failing over.
        const isLocalPrimaryTimeout =
          !params.isBackupCandidate &&
          isLocalAiEndpoint(candidate.id, baseUrl) &&
          /\b(?:timed out|timeout)\b/i.test(msg);
        if (isLocalPrimaryTimeout) {
          return {
            kind: "return",
            result: {
              ok: false,
              error: msg,
              providerName: candidate.name,
              model,
              isQuotaExceeded: false,
            },
          };
        }

        // Only retryable provider failures (quota, 5xx, timeouts) justify switching.
        if (!isRetryableAiError(msg)) {
          return {
            kind: "return",
            result: {
              ok: false,
              error: msg,
              providerId: candidate.id,
              providerName: candidate.name,
              model,
              ...(params.isBackupCandidate ? { autoSwitchedFrom: params.primaryName } : {}),
              isQuotaExceeded: isQuotaExhaustedError(msg),
            },
          };
        }
        break;
      }
    }

    return { kind: "failover", error: lastError };
  });
}
