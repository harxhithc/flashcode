import test from "node:test";
import assert from "node:assert/strict";
import { setStorageForTests } from "../settingsStore.ts";
import {
  canProviderAcceptTranscript,
  chatWithFlashTools,
  clearBackupHealthCacheForTests,
  getModelCapabilityProfile,
  isKnownCloudPreset,
  isUnknownOrLocalBackup,
  rankFailoverCandidates,
} from "../ai.ts";
import { ALL_AGENT_TOOL_NAMES } from "../agent/toolPolicy.ts";
import {
  createMemoryStorage,
  installTauriHarness,
  writeConfig,
} from "../ai/testHarness.mjs";

test("failover prefers same protocol family over cross-protocol providers", () => {
  const candidates = [
    {
      id: "claude",
      name: "Anthropic Claude",
      baseUrl: "https://api.anthropic.com/v1",
      selectedModel: "claude-3-7-sonnet-latest",
      enabled: true,
      requiresKey: true,
    },
    {
      id: "gemini",
      name: "Google Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      selectedModel: "gemini-2.5-flash",
      enabled: true,
      requiresKey: true,
    },
  ];

  const ranked = rankFailoverCandidates({
    candidates,
    primaryProviderId: "groq",
    primaryModel: "openai/gpt-oss-120b",
    primaryBaseUrl: "https://api.groq.com/openai/v1",
    messages: [{ role: "user", content: "Fix SX1278::begin" }],
  });

  assert.deepEqual(
    ranked.compatible.map((c) => c.id),
    ["gemini", "claude"]
  );
});

test("mid-run failover excludes providers incompatible with tool history, vision, context size, or locality", () => {
  const toolTranscript = [
    { role: "user", content: "Fix main.ino" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "main.ino" } }],
    },
    { role: "tool", toolCallId: "call_1", toolName: "read_file", content: "void setup(){}" },
  ];

  const rankedTools = rankFailoverCandidates({
    candidates: [
      {
        id: "ollama",
        name: "Ollama 7B",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5-coder:7b",
        enabled: true,
        requiresKey: false,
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
        id: "vllm",
        name: "vLLM 32B",
        baseUrl: "http://localhost:8000/v1",
        selectedModel: "Qwen/Qwen2.5-Coder-32B-Instruct",
        enabled: true,
        requiresKey: false,
      },
    ],
    primaryProviderId: "lmstudio",
    primaryModel: "qwen3.5-35b",
    primaryBaseUrl: "http://localhost:1234/v1",
    messages: toolTranscript,
  });

  assert.deepEqual(
    rankedTools.compatible.map((c) => c.id),
    ["vllm"]
  );
  assert.equal(rankedTools.skipped.length, 2);
  assert.ok(rankedTools.skipped.some((s) => s.providerId === "ollama"));
  assert.ok(
    rankedTools.skipped.some(
      (s) => s.providerId === "openai" && /Locality isolation/i.test(s.reason)
    )
  );

  // Vision transcript skips non-vision providers
  const visionTranscript = [
    {
      role: "user",
      content: "Check wiring diagram",
      images: [{ mimeType: "image/png", dataUri: "data:image/png;base64,AAAA" }],
    },
  ];
  const rankedVision = rankFailoverCandidates({
    candidates: [
      {
        id: "vllm",
        name: "vLLM Text",
        baseUrl: "http://localhost:8000/v1",
        selectedModel: "Qwen/Qwen2.5-Coder-32B-Instruct",
        enabled: true,
        requiresKey: false,
      },
      {
        id: "openai",
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        selectedModel: "gpt-4o",
        enabled: true,
        requiresKey: true,
      },
    ],
    primaryProviderId: "gemini",
    primaryModel: "gemini-2.5-flash",
    messages: visionTranscript,
  });
  assert.deepEqual(
    rankedVision.compatible.map((c) => c.id),
    ["openai"]
  );
  assert.equal(rankedVision.skipped[0]?.providerId, "vllm");

  // Large transcript skips small-context provider
  const hugeContent = "A".repeat(160_000);
  const vllmCaps = getModelCapabilityProfile(
    "vllm",
    "Qwen/Qwen2.5-Coder-32B-Instruct",
    "http://localhost:8000/v1"
  );
  const geminiCaps = getModelCapabilityProfile("gemini", "gemini-2.5-flash");
  assert.equal(
    canProviderAcceptTranscript(vllmCaps, [{ role: "user", content: hugeContent }]).compatible,
    false
  );
  assert.equal(
    canProviderAcceptTranscript(geminiCaps, [{ role: "user", content: hugeContent }]).compatible,
    true
  );
});

test("chatWithFlashTools keeps the preferred provider and model when continuing a run", async () => {
  clearBackupHealthCacheForTests();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "groq",
    autoFailover: true,
    providers: {
      groq: {
        id: "groq",
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        selectedModel: "openai/gpt-oss-120b",
        enabled: true,
        requiresKey: true,
      },
      openai: {
        id: "openai",
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        selectedModel: "gpt-4o",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const attempted = [];
  const restore = installTauriHarness({
    chatHandler: (req) => {
      attempted.push({ providerId: req.providerId, model: req.model });
      return { reply: "Resumed on the same provider", model: req.model };
    },
  });

  try {
    const res = await chatWithFlashTools(
      [{ role: "user", content: "Continue the fix" }],
      undefined,
      {
        preferredProviderId: "openai",
        preferredModel: "gpt-4o-mini",
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.providerId, "openai");
    assert.equal(res.model, "gpt-4o-mini");
    assert.equal(res.autoSwitchedFrom, undefined);
    assert.deepEqual(attempted, [{ providerId: "openai", model: "gpt-4o-mini" }]);
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools health-checks unknown cloud backups, skips unhealthy ones, and ignores local runtimes", async () => {
  clearBackupHealthCacheForTests();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "groq",
    autoFailover: true,
    providers: {
      groq: {
        id: "groq",
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        selectedModel: "openai/gpt-oss-120b",
        enabled: true,
        requiresKey: true,
      },
      lmstudio: {
        id: "lmstudio",
        name: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
        selectedModel: "local-model",
        enabled: true,
        requiresKey: false,
      },
      "custom-cloud": {
        id: "custom-cloud",
        name: "Custom Cloud Endpoint",
        baseUrl: "https://inference.example.com/v1",
        selectedModel: "Qwen/Qwen2.5-Coder-32B-Instruct",
        enabled: true,
        requiresKey: true,
      },
      claude: {
        id: "claude",
        name: "Anthropic Claude",
        baseUrl: "https://api.anthropic.com/v1",
        selectedModel: "claude-3-7-sonnet-latest",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  assert.equal(
    isKnownCloudPreset({ id: "claude", baseUrl: "https://api.anthropic.com/v1" }),
    true
  );
  assert.equal(
    isUnknownOrLocalBackup({ id: "custom-cloud", baseUrl: "https://inference.example.com/v1" }),
    true
  );

  const healthChecked = [];
  const chatAttempted = [];
  const restore = installTauriHarness({
    healthHandler: (req) => {
      healthChecked.push(req.providerId);
      if (req.providerId === "custom-cloud") {
        return { success: false, latencyMs: 5, error: "Connection refused" };
      }
      return { success: true, latencyMs: 10 };
    },
    chatHandler: (req) => {
      chatAttempted.push(req.providerId);
      if (req.providerId === "groq") {
        throw new Error("HTTP 429 Too Many Requests");
      }
      if (req.providerId === "claude") {
        return { reply: "Fixed via Claude", model: req.model };
      }
      throw new Error(`Unexpected backup received chat request: ${req.providerId}`);
    },
  });

  try {
    const res = await chatWithFlashTools([{ role: "user", content: "Fix SX1278::begin" }]);
    assert.equal(res.ok, true);
    assert.equal(res.providerId, "claude");
    assert.equal(res.autoSwitchedFrom, "Groq");
    assert.deepEqual(healthChecked, ["custom-cloud"]);
    assert.deepEqual(chatAttempted, ["groq", "claude"]);
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools succeeds on healthy local vLLM backup from local Ollama and caps tools to capability maxTools", async () => {
  clearBackupHealthCacheForTests();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "ollama",
    autoFailover: true,
    providers: {
      ollama: {
        id: "ollama",
        name: "Local Ollama",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5-coder:32b",
        enabled: true,
        requiresKey: false,
      },
      vllm: {
        id: "vllm",
        name: "Local vLLM",
        baseUrl: "http://127.0.0.1:8000/v1",
        selectedModel: "Qwen/Qwen2.5-Coder-7B-Instruct",
        enabled: true,
        requiresKey: false,
      },
    },
  });

  let vllmReq;
  const restore = installTauriHarness({
    healthHandler: () => ({ success: true, latencyMs: 3, message: "Connected" }),
    chatHandler: (req) => {
      if (req.providerId === "ollama") {
        throw new Error("HTTP 503 Service Unavailable");
      }
      vllmReq = req;
      return { reply: "Patched via vLLM", model: req.model };
    },
  });

  try {
    const res = await chatWithFlashTools([{ role: "user", content: "Fix main.ino" }], undefined, {
      allowedTools: [...ALL_AGENT_TOOL_NAMES],
    });
    assert.equal(res.ok, true);
    assert.equal(res.providerId, "vllm");
    assert.equal(res.autoSwitchedFrom, "Local Ollama");
    assert.ok(vllmReq.allowedTools.length <= 8);
    assert.ok(vllmReq.allowedTools.includes("read_file"));
    assert.ok(vllmReq.allowedTools.includes("apply_patch"));
    assert.ok(vllmReq.allowedTools.includes("compile_active_sketch"));
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools preserves autoSwitchedFrom on backup failure and gates thinkingMode to capable models", async () => {
  clearBackupHealthCacheForTests();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "groq",
    autoFailover: true,
    providers: {
      groq: {
        id: "groq",
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        selectedModel: "openai/gpt-oss-120b",
        enabled: true,
        requiresKey: true,
      },
      openai: {
        id: "openai",
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        selectedModel: "gpt-4o",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const seenReqs = [];
  const restore = installTauriHarness({
    chatHandler: (req) => {
      seenReqs.push(req);
      if (req.providerId === "groq") {
        throw new Error("HTTP 429 Too Many Requests");
      }
      throw new Error("HTTP 400 Invalid request on backup");
    },
  });

  try {
    const res = await chatWithFlashTools(
      [{ role: "user", content: "Fix sketch" }],
      undefined,
      { thinkingMode: "off" }
    );
    assert.equal(res.ok, false);
    assert.equal(res.providerId, "openai");
    assert.equal(res.providerName, "OpenAI");
    assert.equal(res.model, "gpt-4o");
    assert.equal(res.autoSwitchedFrom, "Groq");
    assert.equal(seenReqs[0].thinkingMode, "off");
    assert.equal(seenReqs[1].thinkingMode, undefined);
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

// evals/rust-capability-matrix.json is the cross-language capability contract.
// The Rust resolver (ai::tests::parity) and this TypeScript resolver must agree
// with it field-by-field. Wire names differ between the two type vocabularies, so
// the mapping table below is the reviewed contract, not an accident of naming.
