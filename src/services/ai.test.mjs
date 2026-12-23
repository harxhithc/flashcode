import test from "node:test";
import assert from "node:assert/strict";
import {
  serializeKeys,
  parseStoredKeys,
  migrateLegacyKeysToKeychainWithDeps as migrateLegacyKeysToKeychain,
} from "./aiSecrets.ts";

test("serializeKeys and parseStoredKeys handle single and multiple keys", () => {
  assert.equal(serializeKeys([]), "");
  assert.equal(serializeKeys(["  sk-one  "]), "sk-one");
  assert.deepEqual(parseStoredKeys("sk-one"), ["sk-one"]);

  const multi = serializeKeys(["sk-1", " sk-2 ", ""]);
  assert.equal(multi, '["sk-1","sk-2"]');
  assert.deepEqual(parseStoredKeys(multi), ["sk-1", "sk-2"]);
  assert.deepEqual(parseStoredKeys(null), []);
  assert.deepEqual(parseStoredKeys("   "), []);
});

test("migrateLegacyKeysToKeychain moves persisted keys and purges plaintext", async () => {
  const store = new Map();
  store.set(
    "flashcode_ai_config_v1",
    JSON.stringify({
      activeProviderId: "groq",
      autoFailover: true,
      providers: {
        groq: {
          id: "groq",
          name: "Groq",
          apiKeys: ["gsk_test_123", "gsk_test_456"],
          baseUrl: "https://api.groq.com/openai/v1",
          selectedModel: "qwen/qwen3.8-27b",
          enabled: true,
          requiresKey: true,
        },
        ollama: {
          id: "ollama",
          name: "Ollama",
          apiKeys: [],
          baseUrl: "http://localhost:11434/v1",
          selectedModel: "llama3",
          enabled: true,
          requiresKey: false,
        },
      },
    })
  );

  const written = [];
  const migrated = await migrateLegacyKeysToKeychain({
    inTauri: () => true,
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
    writeKey: async (provider, apiKey) => {
      written.push({ provider, apiKey });
    },
  });

  assert.equal(migrated, true);
  assert.deepEqual(written, [
    { provider: "groq", apiKey: '["gsk_test_123","gsk_test_456"]' },
  ]);

  const updated = JSON.parse(store.get("flashcode_ai_config_v1"));
  assert.equal(updated.activeProviderId, "groq");
  assert.equal("apiKeys" in updated.providers.groq, false);
  assert.equal("apiKeys" in updated.providers.ollama, false);
  assert.equal(updated.providers.groq.selectedModel, "qwen/qwen3.8-27b");
});

test("migrateLegacyKeysToKeychain is a no-op outside Tauri", async () => {
  const migrated = await migrateLegacyKeysToKeychain({
    inTauri: () => false,
    storage: {
      getItem: () => null,
      setItem: () => {},
    },
    writeKey: async () => {
      throw new Error("Should not write outside Tauri");
    },
  });
  assert.equal(migrated, false);
});
