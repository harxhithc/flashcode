import test from "node:test";
import assert from "node:assert/strict";
import { setIpcAdapterForTests } from "../ipc.ts";
import { setStorageForTests } from "../settingsStore.ts";
import {
  chatWithFlash,
  chatWithFlashTools,
  clearBackupHealthCacheForTests,
} from "../ai.ts";
import {
  createMemoryStorage,
  installTauriHarness,
  writeConfig,
} from "./testHarness.mjs";

test("chatWithFlashTools retries HTTP 413/TPM errors with compacted history and smaller maxTokens", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "groq",
    autoFailover: false,
    providers: {
      groq: {
        id: "groq",
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        selectedModel: "openai/gpt-oss-120b",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const requests = [];
  const restore = installTauriHarness((req) => {
    requests.push(req);
    if (requests.length === 1) {
      throw new Error(
        "HTTP 413: Request too large for model openai/gpt-oss-120b in organization org_123 on tokens per minute (TPM): Limit 8000, Requested 8246"
      );
    }
    return { reply: "Recovered after shrinking", model: req.model };
  });

  const longHistory = Array.from({ length: 16 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `turn ${index} ${"x".repeat(2000)}`,
  }));

  try {
    const result = await chatWithFlashTools(longHistory, undefined, {
      maxTokens: 2048,
      allowedTools: ["read_file", "apply_patch"],
    });
    assert.equal(result.ok, true);
    assert.equal(result.reply, "Recovered after shrinking");
    assert.equal(requests.length, 2);
    assert.ok(requests[1].maxTokens < requests[0].maxTokens);
    const charCount = (req) =>
      req.messages.reduce((sum, msg) => sum + (msg.content?.length || 0), 0);
    assert.ok(charCount(requests[1]) < charCount(requests[0]));
    assert.equal(requests[0].allowedTools.includes("read_file"), true);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools preflight fits large free_fast requests before sending", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "groq",
    autoFailover: false,
    providers: {
      groq: {
        id: "groq",
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        selectedModel: "openai/gpt-oss-120b",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const requests = [];
  const restore = installTauriHarness((req) => {
    requests.push(req);
    return { reply: "ok", model: req.model };
  });
  const longHistory = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `turn ${index} ${"x".repeat(2000)}`,
  }));

  try {
    const result = await chatWithFlashTools(longHistory, undefined, {
      maxTokens: 2048,
      allowedTools: ["read_file", "apply_patch", "compile_active_sketch"],
    });
    assert.equal(result.ok, true);
    assert.equal(requests.length, 1);
    const request = requests[0];
    const transcriptChars = request.messages.reduce(
      (sum, msg) => sum + (msg.content?.length || 0),
      0
    );
    assert.ok(transcriptChars < longHistory.reduce((sum, msg) => sum + msg.content.length, 0));
    assert.ok(request.maxTokens <= 2048);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools passes cancelKey, invokes cancel_agent_request on abort, and surfaces usage", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "openai",
    autoFailover: false,
    providers: {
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

  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const cancelledKeys = [];
  let seenCancelKey;
  let resolveSlowChat;

  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "get_api_key") return "sk-test";
      if (command === "list_configured_providers") return [];
      if (command === "cancel_agent_request") {
        cancelledKeys.push(args.cancelKey);
        return null;
      }
      if (command === "ai_chat_request") {
        if (args.req.messages[0]?.content === "usage-check") {
          return {
            reply: "ok",
            model: args.req.model,
            usage: {
              promptTokens: 300,
              completionTokens: 45,
              totalTokens: 345,
              cachedTokens: 200,
            },
          };
        }
        seenCancelKey = args.req.cancelKey;
        return new Promise((resolve) => {
          resolveSlowChat = resolve;
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });

  try {
    const usageRes = await chatWithFlashTools([{ role: "user", content: "usage-check" }]);
    assert.equal(usageRes.ok, true);
    assert.deepEqual(usageRes.usage, {
      promptTokens: 300,
      completionTokens: 45,
      totalTokens: 345,
      cachedTokens: 200,
    });

    const controller = new AbortController();
    const pending = chatWithFlashTools(
      [{ role: "user", content: "slow-request" }],
      controller.signal
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(typeof seenCancelKey, "string");
    assert.ok(seenCancelKey.startsWith("cancel-"));

    controller.abort();
    const abortedRes = await pending;
    assert.equal(abortedRes.ok, false);
    assert.equal(abortedRes.error, "Aborted by user.");
    assert.deepEqual(cancelledKeys, [seenCancelKey]);
    if (resolveSlowChat) resolveSlowChat({ reply: "late", model: "gpt-4o" });
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools omits native tools when allowedTools=[] and does not fail over to cloud on local timeout", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "lmstudio",
    autoFailover: true,
    providers: {
      lmstudio: {
        id: "lmstudio",
        name: "LM Studio",
        baseUrl: "http://localhost:1234/v1",
        selectedModel: "local-model",
        enabled: true,
        requiresKey: false,
      },
      gemini: {
        id: "gemini",
        name: "Google Gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        selectedModel: "gemini-2.5-flash",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const seenReqs = [];
  const restore = installTauriHarness((req) => {
    seenReqs.push(req);
    if (req.providerId === "lmstudio" && req.messages[0]?.content === "greeting") {
      return { reply: "Hello!", model: "qwen3.5-4b" };
    }
    if (req.providerId === "lmstudio") {
      throw new Error(
        "Timed out waiting for local AI server waiting for first response token (prompt processing) (600s)."
      );
    }
    throw new Error(`Should not fail over to cloud provider ${req.providerId} on local timeout`);
  });

  try {
    const okRes = await chatWithFlashTools([{ role: "user", content: "greeting" }], undefined, {
      allowedTools: [],
    });
    assert.equal(okRes.ok, true);
    assert.equal(seenReqs[0].enableTools, false);
    assert.equal(seenReqs[0].allowedTools, undefined);

    const timeoutRes = await chatWithFlashTools([{ role: "user", content: "Fix sketch" }]);
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.providerName, "LM Studio");
    assert.ok(timeoutRes.error?.includes("Timed out waiting for local AI server"));
    assert.equal(seenReqs.length, 2);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("cloud primary never fails over to local runtimes (LM Studio / Ollama) and preserves primary error attribution", async () => {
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
      ollama: {
        id: "ollama",
        name: "Local Ollama",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5-coder",
        enabled: true,
        requiresKey: false,
      },
    },
  });

  const attempted = [];
  let healthChecks = 0;
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "get_api_key") return `key-${args.provider}`;
      if (command === "list_configured_providers") return [];
      if (command === "ai_test_connection") {
        healthChecks++;
        return { success: false, error: "Connection refused" };
      }
      if (command === "ai_chat_request") {
        attempted.push(args.req.providerId);
        if (args.req.providerId === "groq") {
          throw new Error("HTTP 429 Too Many Requests");
        }
        throw new Error(`Local runtime ${args.req.providerId} must never be invoked for cloud failover`);
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });

  try {
    const toolRes = await chatWithFlashTools([{ role: "user", content: "Verify sketch" }]);
    assert.equal(toolRes.ok, false);
    assert.equal(toolRes.providerId, "groq");
    assert.equal(toolRes.providerName, "Groq");
    assert.equal(toolRes.autoSwitchedFrom, undefined);
    assert.equal(toolRes.isQuotaExceeded, true);
    assert.match(toolRes.error || "", /429/);
    assert.deepEqual(attempted, ["groq"]);
    assert.equal(healthChecks, 0);

    const chatRes = await chatWithFlash("Verify sketch", "void setup(){}");
    assert.equal(chatRes.providerName, "Groq");
    assert.equal(chatRes.autoSwitchedFrom, undefined);
    assert.equal(chatRes.isQuotaExceeded, true);
    assert.match(chatRes.error || "", /429/);
    assert.deepEqual(attempted, ["groq", "groq"]);
    assert.equal(healthChecks, 0);
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

test("local primary never fails over to cloud on non-timeout errors and skips LM Studio with no loaded model", async () => {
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
      lmstudio: {
        id: "lmstudio",
        name: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
        selectedModel: "local-model",
        enabled: true,
        requiresKey: false,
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
  const healthChecked = [];
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "get_api_key") return `key-${args.provider}`;
      if (command === "list_configured_providers") return [];
      if (command === "ai_resolve_active_model_profile") {
        return { resolvedModel: "local-model", cached: false };
      }
      if (command === "ai_test_connection") {
        healthChecked.push(args.req.providerId);
        return {
          success: true,
          latencyMs: 3,
          message: "Connected to LM Studio • No model loaded yet (3ms)",
        };
      }
      if (command === "ai_chat_request") {
        attempted.push(args.req.providerId);
        if (args.req.providerId === "ollama") {
          throw new Error("HTTP 503 Service Unavailable");
        }
        throw new Error(`Unexpected failover attempt to ${args.req.providerId}`);
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });

  try {
    const res = await chatWithFlashTools([{ role: "user", content: "Fix sketch" }]);
    assert.equal(res.ok, false);
    assert.equal(res.providerId, "ollama");
    assert.equal(res.providerName, "Local Ollama");
    assert.equal(res.autoSwitchedFrom, undefined);
    assert.match(res.error || "", /503/);
    assert.deepEqual(healthChecked, ["lmstudio"]);
    assert.deepEqual(attempted, ["ollama"]);
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});
