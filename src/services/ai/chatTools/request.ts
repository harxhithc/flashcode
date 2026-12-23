import { fitMessagesToRequestBudget } from "../../agent/budget.ts";
import { validateAgentTranscript } from "../../agent/transcript.ts";
import {
  type LocalStoredProvider,
  ensureLegacyMigration,
  getProviderKeys,
  getStoredConfig,
} from "../../aiConfigStore.ts";
import { PRESET_PROVIDERS } from "../../aiPresets.ts";
import { isQuotaExhaustedError } from "../../aiRetryHelper.ts";
import { isEndpointAllowedByPolicy, useGovernancePolicy } from "../../policy.ts";
import type { ModelCapabilityProfile } from "../../providerAdapters/types.ts";
import { getModelCapabilityProfile } from "../../providerAdapters/capabilities.ts";
import { isUnknownOrLocalBackup } from "../../providerAdapters/failover.ts";
import { selectCompatibleToolsForCapability } from "../../providerAdapters/toolSelection.ts";
import { validateChatPayloadBeforeSend } from "../../providerAdapters/validation.ts";
import { isTauri } from "../../utils.ts";
import { checkBackupProviderHealth } from "../backupHealth.ts";
import {
  type ActiveModelProfileResolution,
  resolveActiveModelProfile,
} from "../modelProfile.ts";
import {
  buildProviderRequestExtras,
  resolveProviderTemperature,
} from "../providerExtras.ts";
import type {
  AgentToolMessage,
  AiThinkingMode,
  AiToolChatResult,
} from "../types.ts";
import { executeCandidateToolRequest } from "./candidate.ts";
import { collectEligibleFailoverBackups } from "./failover.ts";

export async function chatWithFlashTools(
  messages: AgentToolMessage[],
  signal?: AbortSignal,
  options?: {
    maxTokens?: number;
    reasoningEffort?: "low" | "medium" | "high" | undefined;
    thinkingMode?: AiThinkingMode | undefined;
    preferredProviderId?: string | undefined;
    /** Model to keep when continuing a run on the same provider. */
    preferredModel?: string | undefined;
    allowedTools?: string[] | undefined;
    healthCheck?: (
      candidate: LocalStoredProvider,
      baseUrl: string,
      signal?: AbortSignal
    ) => Promise<{ healthy: boolean; reason?: string }>;
  }
): Promise<AiToolChatResult> {
  if (signal?.aborted) {
    return { ok: false, error: "Aborted by user." };
  }

  await ensureLegacyMigration();
  const stored = getStoredConfig();
  const activeId = stored.activeProviderId;
  if (!activeId || !stored.providers[activeId]) {
    return {
      ok: false,
      error: "No AI provider configured. Open Settings to connect an AI provider.",
    };
  }

  const primary = stored.providers[activeId];
  if (!isTauri()) {
    return {
      ok: false,
      providerName: primary.name,
      error: "Autonomous tool calling requires the FlashCode Desktop (Tauri) runtime.",
    };
  }

  const validatedMessages = validateAgentTranscript(messages);

  // Start with the sticky run provider (if continuing a failover run) or the active primary.
  // Backups are resolved lazily on failover using strict cloud/local locality isolation and
  // error-aware capability ranking so local runtimes are never selected for cloud failures.
  const preferred = options?.preferredProviderId
    ? stored.providers[options.preferredProviderId]
    : undefined;
  const leadCandidate = preferred?.enabled ? preferred : primary;
  const candidates: LocalStoredProvider[] = [leadCandidate];
  let backupsExpanded = false;

  const resolveCandidateModel = (candidate: LocalStoredProvider, presetModel?: string) =>
    options?.preferredModel &&
    options.preferredProviderId &&
    candidate.id === options.preferredProviderId
      ? options.preferredModel
      : candidate.selectedModel || presetModel || "qwen/qwen3.8-27b";

  const resolvedProfileCache = new Map<string, ActiveModelProfileResolution>();
  const resolveCandidateModelAndCapabilities = async (
    providerId: string,
    selectedModel: string,
    baseUrl: string
  ): Promise<{ model: string; capability: ModelCapabilityProfile }> => {
    if (selectedModel === "local-model" && isTauri()) {
      const cacheKey = `${providerId}|${baseUrl}|${selectedModel}`;
      let resolved = resolvedProfileCache.get(cacheKey);
      if (!resolved) {
        resolved = await resolveActiveModelProfile(providerId, baseUrl, selectedModel);
        resolvedProfileCache.set(cacheKey, resolved);
      }
      return {
        model: resolved.resolvedModel,
        capability: resolved.capabilities,
      };
    }
    return {
      model: selectedModel,
      capability: getModelCapabilityProfile(providerId, selectedModel, baseUrl),
    };
  };

  const leadPreset = PRESET_PROVIDERS.find((p) => p.id === leadCandidate.id);
  const rawLeadModel = resolveCandidateModel(leadCandidate, leadPreset?.defaultModel);
  const leadBaseUrl = leadCandidate.baseUrl || leadPreset?.defaultBaseUrl || "";
  const { model: leadModel } = await resolveCandidateModelAndCapabilities(
    leadCandidate.id,
    rawLeadModel,
    leadBaseUrl
  );

  const policy = useGovernancePolicy()();
  let lastError = "AI request failed.";
  let lastProviderId: string | undefined = leadCandidate.id;
  let lastProviderName = leadCandidate.name;
  let lastModel: string | undefined = leadModel;
  let firstPreFlightError: string | undefined;
  let anyAttempted = false;
  let anyPolicyBlocked = false;
  let lastAttemptedWasBackup = false;
  const healthChecker =
    options?.healthCheck ??
    ((cand, url, sig) => checkBackupProviderHealth(cand.id, url, sig));

  const expandBackupsOnce = async (primaryError?: string) => {
    if (backupsExpanded || !stored.autoFailover) return;
    backupsExpanded = true;
    const rankedBackups = await collectEligibleFailoverBackups({
      stored,
      failedProviderId: leadCandidate.id,
      primaryProviderId: leadCandidate.id,
      primaryModel: leadModel,
      primaryBaseUrl: leadBaseUrl,
      primaryError,
      messages: validatedMessages,
      maxTokens: options?.maxTokens,
      policy,
    });
    for (const backup of rankedBackups) {
      if (!candidates.some((c) => c.id === backup.id)) {
        candidates.push(backup);
      }
    }
  };

  for (let idx = 0; idx < candidates.length; idx++) {
    const candidate = candidates[idx]!;
    const preset = PRESET_PROVIDERS.find((p) => p.id === candidate.id);
    const baseUrl = candidate.baseUrl || preset?.defaultBaseUrl || "https://api.groq.com/openai/v1";
    const rawModel = resolveCandidateModel(candidate, preset?.defaultModel);
    const { model, capability } = await resolveCandidateModelAndCapabilities(
      candidate.id,
      rawModel,
      baseUrl
    );
    const candidateMaxTokens = candidate.options?.maxTokens;
    const requestedMaxTokens =
      candidateMaxTokens !== undefined
        ? options?.maxTokens !== undefined && options.maxTokens < 2048
          ? Math.min(options.maxTokens, candidateMaxTokens)
          : candidateMaxTokens
        : options?.maxTokens ?? capability.maxOutputTokens;
    const maxTokens = Math.min(requestedMaxTokens, capability.maxOutputTokens);
    const candidateTemperature = resolveProviderTemperature(0.2, candidate.options);
    const candidateExtras = buildProviderRequestExtras(candidate.id, baseUrl, candidate.options);
    const adaptedAllowedTools = selectCompatibleToolsForCapability(
      options?.allowedTools,
      capability
    );
    const enableToolsForTurn =
      capability.supportsNativeTools &&
      !(Array.isArray(options?.allowedTools) && options.allowedTools.length === 0);
    const isBackupCandidate =
      candidate.id !== activeId && candidate.id !== options?.preferredProviderId;

    if (!isEndpointAllowedByPolicy(baseUrl, policy)) {
      anyPolicyBlocked = true;
      const reason = `Blocked by Enterprise Air-Gapped Policy: '${baseUrl}' is not a loopback or allowlisted endpoint.`;
      if (!anyAttempted && !firstPreFlightError) firstPreFlightError = reason;
      if (idx === 0) await expandBackupsOnce(reason);
      continue;
    }

    const keys = await getProviderKeys(candidate.id, stored);
    if ((candidate.requiresKey ?? preset?.requiresKey ?? true) && keys.length === 0) {
      const reason = `Missing API key for ${candidate.name}. Please add a valid key in Provider Settings.`;
      if (!anyAttempted && !firstPreFlightError) firstPreFlightError = reason;
      if (idx === 0) await expandBackupsOnce(reason);
      continue;
    }

    if (signal?.aborted) {
      return { ok: false, error: "Aborted by user.", providerName: candidate.name, model };
    }

    const initialFit = fitMessagesToRequestBudget({
      capability,
      messages: validatedMessages,
      maxTokens,
      enableTools: enableToolsForTurn,
      allowedTools: adaptedAllowedTools,
    });
    const payloadValidation = validateChatPayloadBeforeSend({
      providerId: candidate.id,
      baseUrl,
      model,
      messages: initialFit.messages,
      maxTokens: initialFit.maxTokens,
      enableTools: enableToolsForTurn,
      allowedTools: adaptedAllowedTools,
    });
    if (!payloadValidation.ok) {
      if (!anyAttempted && !firstPreFlightError) firstPreFlightError = payloadValidation.error;
      if (idx === 0) await expandBackupsOnce(payloadValidation.error);
      continue;
    }

    if (isBackupCandidate && isUnknownOrLocalBackup({ id: candidate.id, baseUrl })) {
      const health = await healthChecker(candidate, baseUrl, signal);
      if (signal?.aborted) {
        return {
          ok: false,
          error: "Aborted by user.",
          providerName: lastProviderName,
          model: lastModel,
        };
      }
      if (!health.healthy) {
        if (!anyAttempted && !firstPreFlightError) {
          firstPreFlightError = `Backup provider ${candidate.name} failed health check: ${health.reason || "unavailable"}`;
        }
        continue;
      }
    }

    // Only attribute provider/model/error once an actual inference request is attempted.
    anyAttempted = true;
    lastProviderId = candidate.id;
    lastProviderName = candidate.name;
    lastModel = model;
    lastAttemptedWasBackup = isBackupCandidate;

    const outcome = await executeCandidateToolRequest({
      candidate,
      primaryName: primary.name,
      baseUrl,
      model,
      capability,
      temperature: candidateTemperature,
      extras: candidateExtras,
      enableToolsForTurn,
      adaptedAllowedTools,
      initialMessages: initialFit.messages,
      initialMaxTokens: initialFit.maxTokens,
      isBackupCandidate,
      signal,
      reasoningEffort: options?.reasoningEffort,
      thinkingMode: options?.thinkingMode,
    });

    if (outcome.kind === "return") {
      return outcome.result;
    }
    lastError = outcome.error;
    if (idx === 0) {
      await expandBackupsOnce(outcome.error);
    }
  }

  const finalError = anyAttempted ? lastError : (firstPreFlightError ?? lastError);
  return {
    ok: false,
    error: finalError,
    providerId: lastProviderId,
    providerName: lastProviderName,
    model: lastModel,
    ...(anyAttempted && lastAttemptedWasBackup ? { autoSwitchedFrom: primary.name } : {}),
    isQuotaExceeded: isQuotaExhaustedError(finalError),
    ...(anyPolicyBlocked && !anyAttempted ? { blockedByPolicy: true } : {}),
  };
}
