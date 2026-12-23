import test from "node:test";
import assert from "node:assert/strict";
import { setStorageForTests } from "../settingsStore.ts";
import { chatWithFlashTools } from "../ai.ts";
import {
  createMemoryStorage,
  installTauriHarness,
  writeConfig,
} from "./testHarness.mjs";

test("chatWithFlashTools fails over to a backup provider and preserves tool calls", async () => {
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
        selectedModel: "qwen",
        enabled: true,
        requiresKey: true,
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

  const restore = installTauriHarness((req) => {
    if (req.providerId === "groq") {
      throw new Error("HTTP 429 Too Many Requests");
    }
    if (req.providerId === "gemini") {
      return {
        reply: "",
        model: req.model,
        toolCalls: [
          { id: "call_1", name: "find_symbol", arguments: { symbol: "SX1278::begin" } },
        ],
      };
    }
    throw new Error(`Unexpected provider: ${req.providerId}`);
  });

  try {
    const result = await chatWithFlashTools([{ role: "user", content: "Fix radio_manager.cpp:47" }]);
    assert.equal(result.ok, true);
    assert.equal(result.providerName, "Google Gemini");
    assert.equal(result.autoSwitchedFrom, "Groq");
    assert.equal(result.toolCalls?.length, 1);
    assert.equal(result.toolCalls?.[0]?.name, "find_symbol");
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools disables native tool schemas for text-only models", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  writeConfig(storage, {
    activeProviderId: "ollama",
    autoFailover: false,
    providers: {
      ollama: {
        id: "ollama",
        name: "Ollama",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5:7b",
        enabled: true,
        requiresKey: false,
      },
    },
  });

  const seenEnableTools = [];
  const restore = installTauriHarness((req) => {
    seenEnableTools.push(req.enableTools);
    return { reply: "ok", model: req.model };
  });

  try {
    const result = await chatWithFlashTools([{ role: "user", content: "Check pinMode" }]);
    assert.equal(result.ok, true);
    assert.deepEqual(seenEnableTools, [false]);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools prefers capability-strong backups during failover", async () => {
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
        selectedModel: "qwen",
        enabled: true,
        requiresKey: true,
      },
      ollama: {
        id: "ollama",
        name: "Ollama",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5:3b",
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

  const attempts = [];
  const restore = installTauriHarness((req) => {
    attempts.push(req.providerId);
    if (req.providerId === "groq") {
      throw new Error("HTTP 429 Too Many Requests");
    }
    if (req.providerId === "openai") {
      return { reply: "strong backup reply", model: req.model };
    }
    throw new Error(`Capability-weak backup used before stronger model: ${req.providerId}`);
  });

  try {
    const result = await chatWithFlashTools([{ role: "user", content: "Fix radio_manager.cpp:47" }]);
    assert.equal(result.ok, true);
    assert.equal(result.providerName, "OpenAI");
    assert.deepEqual(attempts, ["groq", "openai"]);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools sticks to the failover provider on subsequent steps", async () => {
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
        selectedModel: "qwen",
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

  const attempts = [];
  const restore = installTauriHarness((req) => {
    attempts.push(req.providerId);
    if (req.providerId === "groq") {
      throw new Error("HTTP 429 Too Many Requests");
    }
    return { reply: "backup reply", model: req.model };
  });

  try {
    const first = await chatWithFlashTools([{ role: "user", content: "step one" }]);
    assert.equal(first.providerId, "openai");
    assert.equal(first.autoSwitchedFrom, "Groq");

    const second = await chatWithFlashTools([{ role: "user", content: "step two" }], undefined, {
      preferredProviderId: first.providerId,
    });
    assert.equal(second.providerId, "openai");
    assert.equal(second.autoSwitchedFrom, undefined);
    assert.deepEqual(attempts, ["groq", "openai", "openai"]);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools uses dynamic maxTokens from capability profile and honors explicit override", async () => {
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
        selectedModel: "llama-3.1-8b-instant",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const seenMaxTokens = [];
  const restore = installTauriHarness((req) => {
    seenMaxTokens.push(req.maxTokens);
    return { reply: "ok", model: req.model };
  });

  try {
    await chatWithFlashTools([{ role: "user", content: "Check pinMode" }]);
    await chatWithFlashTools([{ role: "user", content: "Check pinMode" }], undefined, {
      maxTokens: 1024,
    });
    assert.deepEqual(seenMaxTokens, [2048, 1024]);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools validates and repairs transcripts before sending to Groq gpt-oss-120b", async () => {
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

  let sentMessages = [];
  const restore = installTauriHarness((req) => {
    sentMessages = req.messages;
    return { reply: "Fixed.", model: req.model };
  });

  try {
    const res = await chatWithFlashTools([
      { role: "system", content: "sys" },
      { role: "user", content: "Fix RadioLib" },
      { role: "tool", toolCallId: "orphan", content: "should be dropped" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "main.ino" } }],
      },
      { role: "tool", toolCallId: "call_1", content: "int state = radio.begin();" },
    ]);
    assert.equal(res.ok, true);
    assert.equal(sentMessages.length, 4);
    assert.equal(sentMessages[3].role, "tool");
    assert.equal(sentMessages[3].toolCallId, "call_1");
    assert.equal(sentMessages[3].toolName, "read_file");
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools forwards allowedTools subset when native tools are enabled", async () => {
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
        selectedModel: "llama-3.1-8b-instant",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  let capturedReq;
  const restore = installTauriHarness((req) => {
    capturedReq = req;
    return { reply: "ok", model: req.model };
  });

  try {
    const subset = ["read_file", "find_symbol", "apply_patch", "compile_active_sketch", "get_compile_diagnostics"];
    const res = await chatWithFlashTools([{ role: "user", content: "Fix" }], undefined, {
      allowedTools: subset,
    });
    assert.equal(res.ok, true);
    assert.equal(capturedReq.enableTools, true);
    assert.deepEqual(capturedReq.allowedTools, subset);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlashTools forwards reasoningEffort and maxTokens only for supported reasoning models", async () => {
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

  const captured = [];
  const restore = installTauriHarness((req) => {
    captured.push(req);
    return { reply: "ok", model: req.model };
  });

  try {
    await chatWithFlashTools([{ role: "user", content: "Fix" }], undefined, {
      maxTokens: 2048,
      reasoningEffort: "low",
    });
    assert.equal(captured[0].maxTokens, 2048);
    assert.equal(captured[0].reasoningEffort, "low");

    await chatWithFlashTools([{ role: "user", content: "Fix" }], undefined, {
      preferredProviderId: "openai",
      preferredModel: "gpt-4o",
      maxTokens: 2048,
      reasoningEffort: "low",
    });
    assert.equal(captured[1].maxTokens, 2048);
    assert.equal(captured[1].reasoningEffort, undefined);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});
