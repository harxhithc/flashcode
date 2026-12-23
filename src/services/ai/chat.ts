import { isConversationalTurn } from "../agent/turnHeuristics.ts";
import {
  ensureLegacyMigration,
  getProviderKeys,
  getStoredConfig,
} from "../aiConfigStore.ts";
import { PRESET_PROVIDERS } from "../aiPresets.ts";
import { isQuotaExhaustedError, isRetryableAiError } from "../aiRetryHelper.ts";
import { logger } from "../logger.ts";
import { useGovernancePolicy } from "../policy.ts";
import { isLocalAiEndpoint } from "../aiRetryHelper.ts";
import { isUnknownOrLocalBackup } from "../providerAdapters/failover.ts";
import { getErrorMessage, isTauri, safeFetchJson } from "../utils.ts";
import { checkBackupProviderHealth } from "./backupHealth.ts";
import { collectEligibleFailoverBackups } from "./chatTools/failover.ts";
import { invokeSingleProviderChat } from "./providerChat/transport.ts";
import { resolveProviderTemperature } from "./providerExtras.ts";
import type {
  AgentToolMessage,
  AiChatPayloadMessage,
  ChatFlashOptions,
} from "./types.ts";

export type { ChatFlashOptions };

export async function chatWithFlash(
  message: string,
  code: string,
  board?: { name?: string; fqbn?: string } | null,
  port?: { port_name?: string } | null,
  history?: { role: string; content: string }[],
  options?: ChatFlashOptions
): Promise<{
  reply: string;
  providerName?: string;
  model?: string;
  requiresProvider?: boolean;
  error?: string;
  autoSwitchedFrom?: string;
  isQuotaExceeded?: boolean;
  minimal?: boolean;
}> {
  if (!isTauri()) {
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, code, board, port, history }),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      const data = await safeFetchJson<{
        reply: string;
        providerName?: string;
        model?: string;
        requiresProvider?: boolean;
        error?: string;
        autoSwitchedFrom?: string;
        isQuotaExceeded?: boolean;
        minimal?: boolean;
      }>(res);
      if (data) return data;
    } catch (err: unknown) {
      if (options?.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return { reply: "Stopped by user.", error: "Aborted by user." };
      }
      logger.warn("ai", "preview chat request failed", err);
    }
  }

  // Direct client-side AI chat via configured providers + OS Keychain
  await ensureLegacyMigration();
  const stored = getStoredConfig();
  let activeId = stored.activeProviderId;
  if (!activeId) {
    const configured = Object.keys(stored.providers);
    if (configured.length > 0) {
      activeId = configured[0] ?? null;
    }
  }

  const prov = activeId ? stored.providers[activeId] : undefined;
  if (!activeId || !prov) {
    return {
      reply: "No active AI provider configured yet. Please open Flash Settings (gear icon in top right) to configure Groq (free), Google Gemini, OpenAI, Claude, OpenRouter, NVIDIA NIM, Local Ollama, or LM Studio.",
      requiresProvider: true,
      error: "No active AI provider configured",
    };
  }
  const preset = PRESET_PROVIDERS.find((p) => p.id === activeId);
  const baseUrl = prov.baseUrl || preset?.defaultBaseUrl || "https://api.groq.com/openai/v1";
  const model = prov.selectedModel || preset?.defaultModel || "qwen/qwen3.8-27b";
  const keys = await getProviderKeys(activeId, stored);
  const apiKey = keys.length > 0 ? keys[0] : "";

  if (prov.requiresKey && !apiKey) {
    return {
      reply: `Please add an API key for ${prov.name} in Settings (gear icon) to use Flash Agent.`,
      requiresProvider: true,
      error: `Missing API key for ${prov.name}`,
    };
  }

  const hasAttachments = Boolean(options?.attachmentContext?.trim());
  const hasImages = Boolean(options?.images?.length);
  const conversationalTurn = isConversationalTurn(message, {
    hasAttachments,
    hasImages,
    hasToolHistory: false,
  });

  const activeFileLabel = options?.activeFileName?.trim() || "sketch.ino";
  const systemPrompt = conversationalTurn
    ? "You are Flash, FlashCode IDE's embedded systems assistant. Reply briefly."
    : `You are Flash, the embedded systems AI engineering agent inside FlashCode IDE.
You specialize in Arduino, ESP32, ESP8266, STM32, RP2040, and embedded C/C++.
Target Board: ${board?.name || "Arduino UNO"} (${board?.fqbn || "arduino:avr:uno"}).
Active Entry File: ${activeFileLabel}
Response contract:
1. When editing a single file, output the COMPLETE compilable code inside <flash_action type="edit_code" path="${activeFileLabel}">...</flash_action> tags (raw C++ only, no markdown fences inside tags).
2. When creating or refactoring across multiple files in the same sketch folder, emit ONE <flash_action type="edit_code" path="filename">...</flash_action> tag per file (e.g. path="utils.h", path="utils.cpp", and path="${activeFileLabel}"). Keep ${activeFileLabel} as the sole .ino file (never create a second .ino file), put #pragma once + #include <Arduino.h> in headers, and #include "module.h" + #include <Arduino.h> in .cpp files.
3. Follow the edit tag(s) with a concise 2-4 bullet engineering summary of hardware pins, libraries, and key changes—do not repeat the code in chat.
4. If the user asks to verify or upload, include <flash_action type="compile" /> or <flash_action type="flash" />.
5. If the user requests code for a different board or the sketch requires another target than Target Board, emit <flash_action type="switch_board" fqbn="vendor:arch:board" /> (e.g. esp32:esp32:esp32cam for AI-Thinker ESP32-CAM) alongside the code—never rewrite the requested board's sketch for the stale board.
6. Only use chat code snippets when the user explicitly asks a conceptual question without requesting file edits.`;

  const messages: AiChatPayloadMessage[] = [{ role: "system", content: systemPrompt }];

  if (history && history.length > 0) {
    for (const h of history.slice(-6)) {
      messages.push({ role: h.role, content: h.content });
    }
  }

  if (conversationalTurn) {
    messages.push({ role: "user", content: message.trim() || message });
  } else {
    const contextSegments: string[] = [];
    if (options?.attachmentContext) {
      contextSegments.push(options.attachmentContext);
    }
    if (options?.files && options.files.length > 1) {
      const fileSections = options.files.map(
        (f) => `--- ${f.name} ---\n\`\`\`cpp\n${f.content}\n\`\`\``
      );
      contextSegments.push(`Current Sketch Files:\n${fileSections.join("\n\n")}`);
    } else if (code) {
      contextSegments.push(`Current Sketch Code (${activeFileLabel}):\n\`\`\`cpp\n${code}\n\`\`\``);
    }
    contextSegments.push(`User Request: ${message}`);
    const userContent = contextSegments.join("\n\n");

    const userMessage: AiChatPayloadMessage = { role: "user", content: userContent };
    if (options?.images && options.images.length > 0) {
      userMessage.images = options.images;
    }
    messages.push(userMessage);
  }

  const chatCallOptions = {
    maxTokens: conversationalTurn ? 192 : prov.options?.maxTokens ?? 4096,
    temperature: resolveProviderTemperature(0.3, prov.options),
    providerOptions: prov.options,
    ...(conversationalTurn
      ? { thinkingMode: options?.thinkingMode ?? "off" }
      : options?.thinkingMode
        ? { thinkingMode: options.thinkingMode }
        : {}),
  };

  try {
    const primaryRes = await invokeSingleProviderChat(
      activeId,
      baseUrl,
      model,
      keys,
      messages,
      options?.signal,
      chatCallOptions
    );
    if (primaryRes.ok) {
      return {
        reply: primaryRes.reply,
        providerName: prov.name,
        model: primaryRes.model,
      };
    }

    if (options?.signal?.aborted) {
      return {
        reply: "Stopped by user.",
        error: "Aborted by user.",
        providerName: prov.name,
        model,
      };
    }

    // Attempt automatic failover across enabled, same-locality backup providers only after primary retries exhaust.
    // Cloud providers never fail over to local runtimes (Ollama/LM Studio/vLLM), and local runtimes never fail over to cloud APIs.
    const isLocalPrimaryTimeout =
      isLocalAiEndpoint(activeId, baseUrl) && /\b(?:timed out|timeout)\b/i.test(primaryRes.error);
    if (stored.autoFailover && !isLocalPrimaryTimeout && isRetryableAiError(primaryRes.error)) {
      const policy = useGovernancePolicy()();
      const toolShapeMessages: AgentToolMessage[] = messages.map((m) => ({
        role: m.role === "system" || m.role === "assistant" ? m.role : "user",
        content: m.content,
        ...(m.images ? { images: m.images } : {}),
      }));
      const backups = await collectEligibleFailoverBackups({
        stored,
        failedProviderId: activeId,
        primaryProviderId: activeId,
        primaryModel: model,
        primaryBaseUrl: baseUrl,
        primaryError: primaryRes.error,
        messages: toolShapeMessages,
        maxTokens: chatCallOptions.maxTokens,
        policy,
      });
      for (const backup of backups) {
        if (options?.signal?.aborted) {
          return {
            reply: "Stopped by user.",
            error: "Aborted by user.",
            providerName: prov.name,
            model,
          };
        }
        const backupPreset = PRESET_PROVIDERS.find((p) => p.id === backup.id);
        const backupUrl =
          backup.baseUrl || backupPreset?.defaultBaseUrl || "https://api.groq.com/openai/v1";
        const backupModel =
          backup.selectedModel || backupPreset?.defaultModel || "qwen/qwen3.8-27b";
        if (isUnknownOrLocalBackup({ id: backup.id, baseUrl: backupUrl })) {
          const health = await checkBackupProviderHealth(backup.id, backupUrl, options?.signal);
          if (!health.healthy) {
            continue;
          }
        }
        const backupKeys = await getProviderKeys(backup.id, stored);
        const backupRes = await invokeSingleProviderChat(
          backup.id,
          backupUrl,
          backupModel,
          backupKeys,
          messages,
          options?.signal,
          {
            ...chatCallOptions,
            maxTokens: conversationalTurn ? 192 : backup.options?.maxTokens ?? 4096,
            temperature: resolveProviderTemperature(0.3, backup.options),
            providerOptions: backup.options,
          }
        );
        if (backupRes.ok) {
          return {
            reply: backupRes.reply,
            providerName: backup.name,
            model: backupRes.model,
            autoSwitchedFrom: prov.name,
          };
        }
      }
    }

    const quotaExhausted = isQuotaExhaustedError(primaryRes.error);
    return {
      reply: `Connection to ${prov.name} failed: ${primaryRes.error}`,
      error: primaryRes.error,
      providerName: prov.name,
      model,
      isQuotaExceeded: quotaExhausted,
    };
  } catch (err: unknown) {
    const msg = getErrorMessage(err);
    return {
      reply: `Connection to ${prov.name} failed: ${msg}. Please verify your network connection or API URL in Settings.`,
      error: msg,
      providerName: prov.name,
      model,
      isQuotaExceeded: isQuotaExhaustedError(msg),
    };
  }
}
