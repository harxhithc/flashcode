import test from "node:test";
import assert from "node:assert/strict";
import { setIpcAdapterForTests } from "../ipc.ts";
import { setStorageForTests } from "../settingsStore.ts";
import { chatWithFlash } from "../ai.ts";
import {
  createMemoryStorage,
  installTauriHarness,
  writeConfig,
} from "./testHarness.mjs";

test("chatWithFlash fails over to an enabled backup provider after a transient primary error", async () => {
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

  const restore = installTauriHarness((req) => {
    if (req.providerId === "groq") {
      throw new Error("HTTP 503 Service Unavailable");
    }
    if (req.providerId === "openai") {
      return { reply: "backup reply", model: req.model };
    }
    throw new Error(`Unexpected provider: ${req.providerId}`);
  });

  try {
    const result = await chatWithFlash("hello", "void setup(){}");
    assert.equal(result.reply, "backup reply");
    assert.equal(result.providerName, "OpenAI");
    assert.equal(result.autoSwitchedFrom, "Groq");
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlash returns the primary provider reply when healthy", async () => {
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
    },
  });

  const restore = installTauriHarness(() => ({ reply: "primary reply", model: "qwen" }));

  try {
    const result = await chatWithFlash("hello", "");
    assert.equal(result.reply, "primary reply");
    assert.equal(result.providerName, "Groq");
    assert.equal(result.error, undefined);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlash reports a missing provider without calling the engine", async () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  const restore = installTauriHarness(() => {
    throw new Error("engine must not be called");
  });

  try {
    const result = await chatWithFlash("hello", "");
    assert.equal(result.requiresProvider, true);
    assert.match(result.reply, /No active AI provider/);
  } finally {
    restore();
    setStorageForTests(undefined);
  }
});

test("chatWithFlash conversational fast-path omits heavy contract and code buffer and wires cancelKey on abort", async () => {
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
        selectedModel: "qwen3.5-4b",
        enabled: true,
        requiresKey: false,
      },
    },
  });

  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const capturedReqs = [];
  const cancelledKeys = [];
  let resolveSlow;

  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "get_api_key") return "";
      if (command === "list_configured_providers") return [];
      if (command === "cancel_agent_request") {
        cancelledKeys.push(args.cancelKey);
        return null;
      }
      if (command === "ai_chat_request") {
        capturedReqs.push(args.req);
        if (args.req.messages.some((m) => m.content.includes("slow-abort"))) {
          return new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return { reply: "Hello!", model: args.req.model };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });

  try {
    const fastRes = await chatWithFlash(
      "hi",
      "void setup() { pinMode(13, OUTPUT); }\nvoid loop() {}",
      { name: "Arduino UNO", fqbn: "arduino:avr:uno" },
      null,
      [],
      {
        activeFileName: "blink.ino",
        files: [
          { name: "blink.ino", content: "void setup() {}" },
          { name: "helper.h", content: "#pragma once" },
        ],
      }
    );
    assert.equal(fastRes.reply, "Hello!");
    assert.equal(capturedReqs.length, 1);
    const fastReq = capturedReqs[0];
    assert.equal(
      fastReq.messages[0].content,
      "You are Flash, FlashCode IDE's embedded systems assistant. Reply briefly."
    );
    assert.equal(fastReq.messages[1].content, "hi");
    assert.equal(fastReq.maxTokens, 192);
    assert.equal(fastReq.thinkingMode, "off");
    assert.equal(fastReq.messages.some((m) => m.content.includes("pinMode(13")), false);
    assert.equal(fastReq.messages.some((m) => m.content.includes("helper.h")), false);

    // Non-conversational turn still includes contract, code, maxTokens 4096, and wires cancelKey
    const controller = new AbortController();
    const slowPromise = chatWithFlash(
      "Fix slow-abort blink.ino",
      "void setup() { pinMode(13, OUTPUT); }",
      { name: "Arduino UNO", fqbn: "arduino:avr:uno" },
      null,
      [],
      { signal: controller.signal, thinkingMode: "medium" }
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(capturedReqs.length, 2);
    const slowReq = capturedReqs[1];
    assert.equal(slowReq.maxTokens, 4096);
    assert.equal(slowReq.thinkingMode, "medium");
    assert.ok(slowReq.messages[0].content.includes("<flash_action"));
    assert.ok(slowReq.messages[1].content.includes("pinMode(13"));
    assert.equal(typeof slowReq.cancelKey, "string");
    assert.ok(slowReq.cancelKey.startsWith("cancel-"));

    controller.abort();
    const aborted = await slowPromise;
    assert.equal(aborted.error, "Aborted by user.");
    assert.deepEqual(cancelledKeys, [slowReq.cancelKey]);
    if (resolveSlow) resolveSlow({ reply: "late", model: "qwen3.5-4b" });
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    setStorageForTests(undefined);
  }
});
