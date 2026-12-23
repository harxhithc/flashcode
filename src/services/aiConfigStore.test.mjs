import test from "node:test";
import assert from "node:assert/strict";
import { setIpcAdapterForTests } from "./ipc.ts";
import { setStorageForTests } from "./settingsStore.ts";
import {
  getAIConfig,
  deleteAIProvider,
  saveAIProvider,
  setActiveAIProvider,
  setAIAutoFailover,
} from "./aiConfigStore.ts";
import { createMemoryStorage } from "./ai/testHarness.mjs";

function installTauriHarness() {
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const keychain = new Map();
  const commands = [];
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      commands.push(command);
      switch (command) {
        case "set_api_key":
          keychain.set(args.provider, args.apiKey);
          return null;
        case "get_api_key":
          return keychain.get(args.provider) ?? null;
        case "delete_api_key":
          keychain.delete(args.provider);
          return null;
        case "list_configured_providers":
          return [...keychain.keys()];
        case "get_governance_policy":
          return {
            airGappedMode: false,
            disableAutoUpdate: false,
            allowedHosts: [],
            policySource: "default",
          };
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    },
    listen: async () => () => {},
  });
  return {
    keychain,
    commands,
    restore() {
      setIpcAdapterForTests(null);
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    },
  };
}

test("saveAIProvider stores keys in the keychain and builds a masked config", async () => {
  const harness = installTauriHarness();
  setStorageForTests(createMemoryStorage());
  try {
    const saved = await saveAIProvider({
      providerId: "groq",
      apiKey: "gsk_live_1234567890",
      makeActive: true,
    });

    assert.equal(saved.success, true);
    assert.equal(saved.activeProviderId, "groq");
    assert.equal(harness.keychain.get("groq"), "gsk_live_1234567890");
    assert.equal(saved.config.providers.groq.hasKey, true);
    assert.equal(saved.config.providers.groq.keyCount, 1);
    assert.equal(saved.config.providers.groq.maskedKey, "gsk_••••••••7890");
    assert.equal(saved.config.activeProviderId, "groq");

    const config = await getAIConfig();
    assert.equal(config.activeProviderId, "groq");
    assert.equal(config.providers.groq.keyCount, 1);
  } finally {
    setStorageForTests(undefined);
    harness.restore();
  }
});

test("setActiveAIProvider and setAIAutoFailover persist locally", async () => {
  const harness = installTauriHarness();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  try {
    await saveAIProvider({ providerId: "groq", apiKey: "gsk_one" });
    await saveAIProvider({ providerId: "openai", apiKey: "sk-two" });

    const active = await setActiveAIProvider("openai");
    assert.equal(active.success, true);
    assert.equal(active.activeProviderId, "openai");
    assert.match(storage.getItem("flashcode_ai_config_v1") ?? "", /"activeProviderId":"openai"/);

    const failover = await setAIAutoFailover(false);
    assert.equal(failover.success, true);
    assert.equal(failover.autoFailover, false);
    assert.match(storage.getItem("flashcode_ai_config_v1") ?? "", /"autoFailover":false/);
  } finally {
    setStorageForTests(undefined);
    harness.restore();
  }
});

test("deleteAIProvider removes the keychain entry and clears the active provider", async () => {
  const harness = installTauriHarness();
  setStorageForTests(createMemoryStorage());
  try {
    await saveAIProvider({ providerId: "groq", apiKey: "gsk_one", makeActive: true });
    await saveAIProvider({ providerId: "openai", apiKey: "sk-two" });

    const deleted = await deleteAIProvider("groq");
    assert.equal(deleted.success, true);
    assert.equal(harness.keychain.has("groq"), false);
    assert.equal(harness.keychain.has("openai"), true);
    assert.equal(deleted.config.activeProviderId, "openai");
  } finally {
    setStorageForTests(undefined);
    harness.restore();
  }
});

test("lmstudio preset disables in-app model selection and normalizes stored selectedModel", async () => {
  const harness = installTauriHarness();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  try {
    const initial = await getAIConfig();
    const lmPreset = initial.presetProviders.find((p) => p.id === "lmstudio");
    assert.ok(lmPreset, "lmstudio preset must exist");
    assert.equal(lmPreset.supportsModelSelection, false);
    assert.equal(lmPreset.defaultModel, "local-model");
    assert.deepEqual(lmPreset.topModels, []);
    assert.deepEqual(lmPreset.models, []);

    // Even if a legacy config or caller passes an explicit model for lmstudio,
    // FlashCode keeps it normalized to local-model because LM Studio manages models directly.
    const saved = await saveAIProvider({
      providerId: "lmstudio",
      baseUrl: "http://127.0.0.1:1234/v1",
      selectedModel: "qwen2.5-coder-7b-instruct",
      makeActive: true,
    });
    assert.equal(saved.success, true);
    assert.equal(saved.config.providers.lmstudio.selectedModel, "local-model");
    assert.equal(saved.config.providers.lmstudio.hasKey, true);

    storage.setItem(
      "flashcode_ai_config_v1",
      JSON.stringify({
        activeProviderId: "lmstudio",
        autoFailover: true,
        providers: {
          lmstudio: {
            id: "lmstudio",
            name: "LM Studio",
            baseUrl: "http://localhost:1234/v1",
            selectedModel: "legacy-hardcoded-model",
            enabled: true,
            requiresKey: false,
          },
        },
      })
    );
    const hydrated = await getAIConfig();
    assert.equal(hydrated.providers.lmstudio.selectedModel, "local-model");
  } finally {
    setStorageForTests(undefined);
    harness.restore();
  }
});

test("openrouter preset and provider configuration options persist, normalize, and reset cleanly", async () => {
  const harness = installTauriHarness();
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  try {
    const initial = await getAIConfig();
    const orPreset = initial.presetProviders.find((p) => p.id === "openrouter");
    assert.ok(orPreset, "openrouter preset must exist");
    assert.equal(orPreset.defaultBaseUrl, "https://openrouter.ai/api/v1");
    assert.equal(orPreset.requiresKey, true);
    assert.equal(orPreset.protocol, "openai");

    const saved = await saveAIProvider({
      providerId: "openrouter",
      apiKey: "sk-or-v1-test-12345678",
      selectedModel: "anthropic/claude-sonnet-4",
      enabled: false,
      options: {
        temperature: 0.45,
        maxTokens: 8192,
        providerSort: "throughput",
        allowFallbacks: false,
        dataCollection: "deny",
        zdr: true,
        providerOrder: ["anthropic", "google-vertex", "anthropic"],
        providerIgnore: ["together"],
        fallbackModels: ["deepseek/deepseek-chat-v3-0324"],
        siteUrl: "https://example.dev",
        appName: "My Bench",
      },
      makeActive: true,
    });

    assert.equal(saved.success, true);
    assert.equal(saved.activeProviderId, "openrouter");
    const prov = saved.config.providers.openrouter;
    assert.equal(prov.enabled, false);
    assert.equal(prov.selectedModel, "anthropic/claude-sonnet-4");
    assert.deepEqual(prov.options, {
      temperature: 0.45,
      maxTokens: 8192,
      providerSort: "throughput",
      allowFallbacks: false,
      dataCollection: "deny",
      zdr: true,
      providerOrder: ["anthropic", "google-vertex"],
      providerIgnore: ["together"],
      fallbackModels: ["deepseek/deepseek-chat-v3-0324"],
      siteUrl: "https://example.dev",
      appName: "My Bench",
    });

    // Clearing options with null removes them while keeping the saved key
    const reset = await saveAIProvider({
      providerId: "openrouter",
      enabled: true,
      options: null,
      makeActive: true,
    });
    assert.equal(reset.config.providers.openrouter.enabled, true);
    assert.equal(reset.config.providers.openrouter.options, undefined);
    assert.equal(reset.config.providers.openrouter.hasKey, true);
  } finally {
    setStorageForTests(undefined);
    harness.restore();
  }
});
