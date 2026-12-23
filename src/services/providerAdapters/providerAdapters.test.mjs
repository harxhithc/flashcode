import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setStorageForTests } from "../settingsStore.ts";
import {
  chatWithFlashTools,
  clearBackupHealthCacheForTests,
  getModelCapabilityProfile,
  isKnownCloudPreset,
} from "../ai.ts";
import {
  FREE_FAST_REQUEST_TOKEN_LIMIT,
  MIN_REQUEST_MAX_TOKENS,
  REQUEST_BUDGET_SAFETY_TOKENS,
} from "./budget.ts";
import { isHybridThinkingModel } from "./detection.ts";
import {
  createMemoryStorage,
  installTauriHarness,
  writeConfig,
} from "../ai/testHarness.mjs";

test("provider capability registry covers OpenAI, Anthropic, Gemini, Groq/Harmony, Ollama, and vLLM", () => {
  const openai = getModelCapabilityProfile("openai", "gpt-4o", "https://api.openai.com/v1");
  assert.equal(openai.protocolFamily, "openai");
  assert.equal(openai.toolDialect, "openai");
  assert.equal(openai.requiresToolResultName, false);
  assert.equal(openai.maxTools, 128);
  assert.equal(openai.schemaComplexity, "full");
  assert.equal(openai.contextWindow, 128_000);
  assert.equal(openai.maxOutputTokens, 8192);
  assert.equal(openai.rateLimitProfile, "standard");
  assert.equal(openai.supportsVision, true);

  const anthropic = getModelCapabilityProfile(
    "claude",
    "claude-3-7-sonnet-latest",
    "https://api.anthropic.com/v1"
  );
  assert.equal(anthropic.protocolFamily, "anthropic");
  assert.equal(anthropic.toolDialect, "anthropic");
  assert.equal(anthropic.requiresToolResultName, false);
  assert.equal(anthropic.maxTools, 64);
  assert.equal(anthropic.schemaComplexity, "full");
  assert.equal(anthropic.contextWindow, 200_000);
  assert.equal(anthropic.supportsVision, true);

  const gemini = getModelCapabilityProfile(
    "gemini",
    "gemini-2.5-flash",
    "https://generativelanguage.googleapis.com/v1beta/openai"
  );
  assert.equal(gemini.protocolFamily, "openai");
  assert.equal(gemini.toolDialect, "gemini_openai");
  assert.equal(gemini.requiresToolResultName, true);
  assert.equal(gemini.maxTools, 64);
  assert.equal(gemini.schemaComplexity, "standard");
  assert.equal(gemini.contextWindow, 1_000_000);
  assert.equal(gemini.rateLimitProfile, "free_standard");

  const harmony = getModelCapabilityProfile(
    "groq",
    "openai/gpt-oss-120b",
    "https://api.groq.com/openai/v1"
  );
  assert.equal(harmony.protocolFamily, "openai");
  assert.equal(harmony.toolDialect, "groq_harmony");
  assert.equal(harmony.requiresToolResultName, true);
  assert.equal(harmony.maxTools, 32);
  assert.equal(harmony.schemaComplexity, "standard");
  assert.equal(harmony.rateLimitProfile, "free_fast");

  const ollamaSmall = getModelCapabilityProfile(
    "ollama",
    "qwen2.5-coder:7b",
    "http://localhost:11434/v1"
  );
  assert.equal(ollamaSmall.protocolFamily, "ollama");
  assert.equal(ollamaSmall.toolDialect, "none");
  assert.equal(ollamaSmall.supportsNativeTools, false);
  assert.equal(ollamaSmall.maxTools, 0);
  assert.equal(ollamaSmall.schemaComplexity, "simple");

  const ollamaLarge = getModelCapabilityProfile(
    "ollama",
    "qwen2.5-coder:32b",
    "http://localhost:11434/v1"
  );
  assert.equal(ollamaLarge.protocolFamily, "ollama");
  assert.equal(ollamaLarge.toolDialect, "ollama");
  assert.equal(ollamaLarge.supportsNativeTools, true);
  assert.equal(ollamaLarge.maxTools, 16);
  assert.equal(ollamaLarge.schemaComplexity, "simple");

  const vllm = getModelCapabilityProfile(
    "vllm",
    "Qwen/Qwen2.5-Coder-32B-Instruct",
    "http://localhost:8000/v1"
  );
  assert.equal(vllm.protocolFamily, "openai");
  assert.equal(vllm.toolDialect, "vllm");
  assert.equal(vllm.requiresToolResultName, false);
  assert.equal(vllm.maxTools, 24);
  assert.equal(vllm.schemaComplexity, "standard");
  assert.equal(vllm.supportsNativeTools, true);

  const customVllmUrl = getModelCapabilityProfile(
    "custom-local",
    "meta-llama/Llama-3.3-70B-Instruct",
    "http://127.0.0.1:8000/v1"
  );
  assert.equal(customVllmUrl.protocolFamily, "openai");
  assert.equal(customVllmUrl.toolDialect, "vllm");
});

test("hybrid thinking models, thinkingControlDialect, and qwen3.5 vision capabilities resolve accurately", () => {
  const hybridPositive = [
    "qwen3-8b",
    "qwen3.5-4b",
    "Qwen/Qwen3.5-4B-Instruct",
    "qwq-32b",
    "deepseek-r1-distill-llama-8b",
    "deepseek-reasoner",
    "openai/gpt-oss-120b",
    "glm-4.5-flash",
    "glm-z1-9b",
    "kimi-k2-thinking",
    "o1-preview",
    "o3-mini",
    "o4-mini",
    "gemini-2.5-flash",
    "gemini-3-pro",
  ];
  for (const model of hybridPositive) {
    assert.equal(isHybridThinkingModel(model), true, `Expected hybrid thinking true for ${model}`);
  }

  const hybridNegative = [
    "gpt-4o",
    "claude-3-7-sonnet-latest",
    "llama-3.3-70b-versatile",
    "qwen2.5-coder:7b",
  ];
  for (const model of hybridNegative) {
    assert.equal(isHybridThinkingModel(model), false, `Expected hybrid thinking false for ${model}`);
  }

  const lmStudioQwen35 = getModelCapabilityProfile("lmstudio", "qwen3.5-4b", "http://localhost:1234/v1");
  assert.equal(lmStudioQwen35.smallModelMode, true);
  assert.equal(lmStudioQwen35.supportsVision, true);
  assert.equal(lmStudioQwen35.supportsThinkingToggle, true);
  assert.equal(lmStudioQwen35.thinkingControlDialect, "chat_template_enable_thinking");

  const lmStudioLocal = getModelCapabilityProfile("lmstudio", "local-model", "http://localhost:1234/v1");
  assert.equal(lmStudioLocal.smallModelMode, true);
  assert.equal(lmStudioLocal.supportsThinkingToggle, true);
  assert.equal(lmStudioLocal.thinkingControlDialect, "chat_template_enable_thinking");

  const qwen3Vl = getModelCapabilityProfile("lmstudio", "qwen3-vl-8b", "http://localhost:1234/v1");
  assert.equal(qwen3Vl.supportsVision, true);
  assert.equal(qwen3Vl.supportsThinkingToggle, true);

  const qwen35Vl = getModelCapabilityProfile("lmstudio", "qwen3.5-vl-4b", "http://localhost:1234/v1");
  assert.equal(qwen35Vl.supportsVision, true);
  assert.equal(qwen35Vl.supportsThinkingToggle, true);

  const ollamaQwen3 = getModelCapabilityProfile("ollama", "qwen3:8b", "http://localhost:11434/v1");
  assert.equal(ollamaQwen3.supportsThinkingToggle, true);
  assert.equal(ollamaQwen3.thinkingControlDialect, "ollama_think_flag");

  const ollamaNonThinking = getModelCapabilityProfile("ollama", "qwen2.5-coder:7b", "http://localhost:11434/v1");
  assert.equal(ollamaNonThinking.supportsThinkingToggle, false);
  assert.equal(ollamaNonThinking.thinkingControlDialect, "none");

  const openaiO3 = getModelCapabilityProfile("openai", "o3-mini", "https://api.openai.com/v1");
  assert.equal(openaiO3.supportsThinkingToggle, true);
  assert.equal(openaiO3.thinkingControlDialect, "openai_reasoning_effort");

  const openaiGpt4o = getModelCapabilityProfile("openai", "gpt-4o", "https://api.openai.com/v1");
  assert.equal(openaiGpt4o.supportsThinkingToggle, false);
  assert.equal(openaiGpt4o.thinkingControlDialect, "none");
});

test("openrouter uses OpenAI protocol/tool dialect across Anthropic/Gemini/DeepSeek slugs and forwards routing options", async () => {
  clearBackupHealthCacheForTests();
  assert.equal(
    isKnownCloudPreset({ id: "openrouter", baseUrl: "https://openrouter.ai/api/v1" }),
    true
  );

  const claudeViaOr = getModelCapabilityProfile(
    "openrouter",
    "anthropic/claude-sonnet-4",
    "https://openrouter.ai/api/v1"
  );
  assert.equal(claudeViaOr.protocolFamily, "openai");
  assert.equal(claudeViaOr.toolDialect, "openai");
  assert.equal(claudeViaOr.requiresToolResultName, false);
  assert.equal(claudeViaOr.supportsVision, true);
  assert.equal(claudeViaOr.contextWindow, 200_000);
  assert.equal(claudeViaOr.maxOutputTokens, 8192);

  const geminiViaOr = getModelCapabilityProfile(
    "openrouter",
    "google/gemini-2.5-flash",
    "https://openrouter.ai/api/v1"
  );
  assert.equal(geminiViaOr.protocolFamily, "openai");
  assert.equal(geminiViaOr.toolDialect, "openai");
  assert.equal(geminiViaOr.supportsVision, true);
  assert.equal(geminiViaOr.contextWindow, 1_000_000);
  assert.equal(geminiViaOr.supportsReasoningEffort, true);

  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "openrouter",
    autoFailover: false,
    providers: {
      openrouter: {
        id: "openrouter",
        name: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        selectedModel: "anthropic/claude-sonnet-4",
        enabled: true,
        requiresKey: true,
        options: {
          temperature: 0.4,
          maxTokens: 6000,
          providerSort: "latency",
          allowFallbacks: false,
          dataCollection: "deny",
          zdr: true,
          providerOrder: ["anthropic"],
          providerIgnore: ["together"],
          fallbackModels: ["deepseek/deepseek-chat-v3-0324"],
          siteUrl: "https://flashcodeide.com",
          appName: "FlashCode Test",
        },
      },
    },
  });

  let capturedReq;
  const restore = installTauriHarness({
    chatHandler: (req) => {
      capturedReq = req;
      return { reply: "OK via OpenRouter", model: req.model };
    },
  });

  try {
    const res = await chatWithFlashTools([{ role: "user", content: "Check sketch" }]);
    assert.equal(res.ok, true);
    assert.equal(res.providerId, "openrouter");
    assert.equal(capturedReq.temperature, 0.4);
    assert.equal(capturedReq.maxTokens, 6000);
    assert.deepEqual(capturedReq.fallbackModels, ["deepseek/deepseek-chat-v3-0324"]);
    assert.deepEqual(capturedReq.openrouterProvider, {
      sort: "latency",
      allowFallbacks: false,
      dataCollection: "deny",
      zdr: true,
      order: ["anthropic"],
      ignore: ["together"],
    });
    assert.deepEqual(capturedReq.providerHeaders, {
      httpReferer: "https://flashcodeide.com",
      xTitle: "FlashCode Test",
    });
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

test("capability matrix stays in parity with the TypeScript provider profile resolver", () => {
  const matrix = JSON.parse(
    fs.readFileSync(new URL("../../../evals/rust-capability-matrix.json", import.meta.url), "utf8")
  );
  const normalizeValue = (field, value) => {
    if (field === "protocolFamily" && value === "open_ai") return "openai";
    if (field === "toolDialect" && value === "open_ai") return "openai";
    if (field === "toolDialect" && value === "gemini_open_ai") return "gemini_openai";
    if (field === "thinkingControlDialect" && value === "open_ai_reasoning_effort") {
      return "openai_reasoning_effort";
    }
    return value;
  };
  const tsFieldFor = (field) => (field === "rateLimitClass" ? "rateLimitProfile" : field);

  assert.ok(matrix.length > 0, "capability matrix must not be empty");
  matrix.forEach((entry, i) => {
    const profile = getModelCapabilityProfile(entry.providerId, entry.model, entry.baseUrl);
    for (const [field, jsonValue] of Object.entries(entry.capabilities)) {
      const tsField = tsFieldFor(field);
      const actual = profile[tsField];
      assert.deepEqual(
        actual,
        normalizeValue(field, jsonValue),
        `matrix[${i}] ${entry.providerId}/${entry.model} ${field}: ts=${actual} json=${jsonValue}`
      );
    }
  });
});

test("budget constants stay in parity with Rust providers/tokens.rs", () => {
  const rustSrc = fs.readFileSync(
    new URL("../../../src-tauri/src/engine/ai/providers/tokens.rs", import.meta.url),
    "utf8"
  );
  const parseConst = (name) => {
    const m = rustSrc.match(new RegExp(`const ${name}:[^=]+=\\s*([0-9_]+);`));
    assert.ok(m && m[1], `Missing Rust constant ${name}`);
    return Number(m[1].replace(/_/g, ""));
  };
  assert.equal(FREE_FAST_REQUEST_TOKEN_LIMIT, parseConst("FREE_FAST_REQUEST_TOKEN_LIMIT"));
  assert.equal(REQUEST_BUDGET_SAFETY_TOKENS, parseConst("REQUEST_BUDGET_SAFETY_TOKENS"));
  assert.equal(MIN_REQUEST_MAX_TOKENS, parseConst("REQUEST_MIN_MAX_TOKENS"));
});
