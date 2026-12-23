import test from "node:test";
import assert from "node:assert/strict";
import { setIpcAdapterForTests } from "../ipc.ts";
import {
  SETTINGS_KEYS,
  normalizeThinkingPreference,
  setStorageForTests,
} from "../settingsStore.ts";
import {
  chatWithFlashTools,
  getModelCapabilityProfile,
  pullAIModels,
  rankFailoverCandidates,
  resolveActiveModelProfile,
} from "../ai.ts";
import {
  createMemoryStorage,
  writeConfig,
} from "./testHarness.mjs";

test("getModelCapabilityProfile classifies Groq small/large, Gemini, Anthropic, OpenAI, Ollama, and unknown models", () => {
  const groqSmall = getModelCapabilityProfile("groq", "llama-3.1-8b-instant");
  assert.equal(groqSmall.smallModelMode, true);
  assert.equal(groqSmall.maxOutputTokens, 2048);
  assert.equal(groqSmall.supportsNativeTools, true);
  assert.equal(groqSmall.rateLimitProfile, "free_fast");

  const groqQwen = getModelCapabilityProfile("groq", "qwen/qwen3.8-27b");
  assert.equal(groqQwen.smallModelMode, false);
  assert.equal(groqQwen.maxOutputTokens, 4096);
  assert.equal(groqQwen.rateLimitProfile, "free_fast");

  const groqLarge = getModelCapabilityProfile("groq", "llama-3.3-70b-versatile");
  assert.equal(groqLarge.smallModelMode, false);
  assert.equal(groqLarge.maxOutputTokens, 8192);
  assert.equal(groqLarge.rateLimitProfile, "free_fast");

  const groqOss = getModelCapabilityProfile("groq", "openai/gpt-oss-120b");
  assert.equal(groqOss.smallModelMode, false);
  assert.equal(groqOss.maxOutputTokens, 8192);
  assert.equal(groqOss.rateLimitProfile, "free_fast");

  const geminiFlash = getModelCapabilityProfile("gemini", "gemini-2.5-flash");
  assert.equal(geminiFlash.supportsNativeTools, true);
  assert.equal(geminiFlash.contextWindow, 1_000_000);
  assert.equal(geminiFlash.maxOutputTokens, 8192);
  assert.equal(geminiFlash.smallModelMode, false);
  assert.equal(geminiFlash.rateLimitProfile, "free_standard");

  const geminiPro = getModelCapabilityProfile("gemini", "gemini-2.5-pro");
  assert.equal(geminiPro.contextWindow, 1_000_000);
  assert.equal(geminiPro.rateLimitProfile, "free_standard");

  const claude = getModelCapabilityProfile("claude", "claude-3-7-sonnet-latest");
  assert.equal(claude.supportsNativeTools, true);
  assert.equal(claude.contextWindow, 200_000);
  assert.equal(claude.maxOutputTokens, 8192);
  assert.equal(claude.rateLimitProfile, "standard");

  const openai = getModelCapabilityProfile("openai", "gpt-4.1");
  assert.equal(openai.supportsNativeTools, true);
  assert.equal(openai.contextWindow, 1_000_000);
  assert.equal(openai.maxOutputTokens, 8192);
  assert.equal(openai.rateLimitProfile, "standard");

  const ollamaUnknown = getModelCapabilityProfile("ollama", "qwen2.5-coder");
  assert.equal(ollamaUnknown.smallModelMode, true);
  assert.equal(ollamaUnknown.maxOutputTokens, 2048);

  const ollamaSmall = getModelCapabilityProfile("ollama", "qwen2.5-coder:7b");
  assert.equal(ollamaSmall.smallModelMode, true);
  assert.equal(ollamaSmall.maxOutputTokens, 2048);

  const ollamaLarge = getModelCapabilityProfile("ollama", "qwen2.5-coder:32b");
  assert.equal(ollamaLarge.smallModelMode, false);
  assert.equal(ollamaLarge.maxOutputTokens, 4096);

  const ollamaVeryLarge = getModelCapabilityProfile("ollama", "llama3.3:70b");
  assert.equal(ollamaVeryLarge.smallModelMode, false);
  assert.equal(ollamaVeryLarge.maxOutputTokens, 8192);

  const unknown = getModelCapabilityProfile("custom-provider", "some-mystery-model");
  assert.equal(unknown.supportsNativeTools, true);
  assert.equal(unknown.smallModelMode, false);
  assert.equal(unknown.maxOutputTokens, 4096);
  assert.equal(unknown.rateLimitProfile, "standard");
});

test("pullAIModels fetches live models via ai_list_models in Tauri mode with OpenRouter headers", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "openrouter",
    autoFailover: true,
    providers: {
      openrouter: {
        id: "openrouter",
        name: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        selectedModel: "anthropic/claude-sonnet-4",
        enabled: true,
        requiresKey: true,
        options: {
          siteUrl: "https://flashcodeide.com",
          appName: "FlashCode Desktop",
        },
      },
    },
  });

  let seenReq = null;
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "ai_list_models") {
        seenReq = args.req;
        return {
          success: true,
          models: [
            { id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" },
            { id: "qwen/qwen3-coder:free", name: "Qwen3 Coder Free" },
          ],
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });

  try {
    const res = await pullAIModels({ providerId: "openrouter" });
    assert.equal(res.success, true);
    assert.equal(res.source, "live");
    assert.equal(res.pulledCount, 2);
    assert.ok(res.allModels.includes("qwen/qwen3-coder:free"));
    assert.equal(seenReq.providerId, "openrouter");
    assert.equal(seenReq.baseUrl, "https://openrouter.ai/api/v1");
    assert.deepEqual(seenReq.providerHeaders, {
      httpReferer: "https://flashcodeide.com",
      xTitle: "FlashCode Desktop",
    });
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    setStorageForTests(undefined);
  }
});

test("SETTINGS_KEYS.AI_THINKING_MODE and normalizeThinkingPreference validate auto/off/on", () => {
  assert.equal(SETTINGS_KEYS.AI_THINKING_MODE, "flashcode_ai_thinking_mode");
  assert.equal(normalizeThinkingPreference(undefined), "auto");
  assert.equal(normalizeThinkingPreference(null), "auto");
  assert.equal(normalizeThinkingPreference("AUTO"), "auto");
  assert.equal(normalizeThinkingPreference("off"), "off");
  assert.equal(normalizeThinkingPreference(" ON "), "on");
  assert.equal(normalizeThinkingPreference("invalid"), "auto");
});

test("resolveActiveModelProfile queries backend cache in Tauri and chatWithFlashTools resolves local-model", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "lmstudio",
    autoFailover: false,
    providers: {
      lmstudio: {
        id: "lmstudio",
        name: "LM Studio",
        baseUrl: "http://localhost:1234/v1",
        selectedModel: "local-model",
        enabled: true,
        requiresKey: false,
      },
    },
  });

  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const resolvedCalls = [];
  const chatReqs = [];

  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "get_api_key") return "";
      if (command === "list_configured_providers") return [];
      if (command === "ai_resolve_active_model_profile") {
        resolvedCalls.push(args);
        return {
          resolvedModel: "qwen3.5-4b",
          cached: true,
          capabilities: {
            supportsVision: true,
            supportsThinkingToggle: true,
            thinkingControlDialect: "chat_template_enable_thinking",
          },
        };
      }
      if (command === "ai_chat_request") {
        chatReqs.push(args.req);
        return {
          reply: "Vision + thinking active",
          model: args.req.model,
          ttftMs: 420,
          totalMs: 910,
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });

  try {
    const profileRes = await resolveActiveModelProfile(
      "lmstudio",
      "http://localhost:1234/v1",
      "local-model"
    );
    assert.equal(profileRes.resolvedModel, "qwen3.5-4b");
    assert.equal(profileRes.cached, true);
    assert.equal(profileRes.capabilities.supportsVision, true);
    assert.equal(profileRes.capabilities.supportsThinkingToggle, true);

    const toolRes = await chatWithFlashTools(
      [
        {
          role: "user",
          content: "Check wiring image",
          images: [{ mimeType: "image/png", dataUri: "data:image/png;base64,AAAA" }],
        },
      ],
      undefined,
      { thinkingMode: "off", maxTokens: 256 }
    );
    assert.equal(toolRes.ok, true);
    assert.equal(toolRes.model, "qwen3.5-4b");
    assert.equal(toolRes.ttftMs, 420);
    assert.equal(toolRes.totalMs, 910);
    assert.equal(chatReqs[0].model, "qwen3.5-4b");
    assert.equal(chatReqs[0].thinkingMode, "off");
    assert.equal(resolvedCalls[0].selectedModel, "local-model");

    // Non-Tauri graceful fallback
    delete globalThis.window;
    const fallbackRes = await resolveActiveModelProfile(
      "lmstudio",
      "http://localhost:1234/v1",
      "qwen3.5-4b"
    );
    assert.equal(fallbackRes.resolvedModel, "qwen3.5-4b");
    assert.equal(fallbackRes.cached, false);
    assert.equal(fallbackRes.capabilities.supportsThinkingToggle, true);
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    setStorageForTests(undefined);
  }
});

test("rankFailoverCandidates uses TPM error context to prefer higher-headroom cloud providers", () => {
  const ranked = rankFailoverCandidates({
    candidates: [
      {
        id: "gemini",
        name: "Google Gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        selectedModel: "gemini-2.5-flash",
        enabled: true,
        requiresKey: true,
      },
      {
        id: "openai",
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        selectedModel: "gpt-4o",
        enabled: true,
        requiresKey: true,
      },
      {
        id: "lmstudio",
        name: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
        selectedModel: "local-model",
        enabled: true,
        requiresKey: false,
      },
    ],
    primaryProviderId: "groq",
    primaryModel: "openai/gpt-oss-120b",
    primaryBaseUrl: "https://api.groq.com/openai/v1",
    primaryError: "HTTP 413: Request too large on tokens per minute (TPM): Limit 8000",
    messages: [{ role: "user", content: "Fix ESP32-CAM sketch" }],
  });

  assert.deepEqual(
    ranked.compatible.map((c) => c.id),
    ["openai", "gemini"]
  );
  assert.ok(
    ranked.skipped.some(
      (s) => s.providerId === "lmstudio" && /Locality isolation/i.test(s.reason)
    )
  );
});
