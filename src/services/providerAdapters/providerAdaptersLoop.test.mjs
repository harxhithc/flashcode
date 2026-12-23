import test from "node:test";
import assert from "node:assert/strict";
import { setStorageForTests } from "../settingsStore.ts";
import {
  clearBackupHealthCacheForTests,
  getModelCapabilityProfile,
} from "../ai.ts";
import { runAutonomousAgentLoop } from "../agent/loop/index.ts";
import {
  createMemoryStorage,
  installTauriHarness,
  writeConfig,
} from "../ai/testHarness.mjs";

test("runAutonomousAgentLoop completes multi-step tool loop across mid-run failover without 400s", async () => {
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
      ollama: {
        id: "ollama",
        name: "Ollama Small",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5-coder:7b",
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

  const providerCalls = [];
  const restore = installTauriHarness({
    chatHandler: (req) => {
      providerCalls.push({ providerId: req.providerId, msgCount: req.messages.length });
      if (req.providerId === "groq" && req.messages.length <= 2) {
        return {
          reply: "",
          model: req.model,
          toolCalls: [
            { id: "call_1", name: "read_file", arguments: { path: "main.ino" } },
          ],
        };
      }
      if (req.providerId === "groq") {
        throw new Error("HTTP 429 Too Many Requests");
      }
      if (req.providerId === "openai") {
        // Assert tool history preserved cleanly on failover
        const toolMsg = req.messages.find((m) => m.role === "tool");
        assert.ok(toolMsg);
        assert.equal(toolMsg.toolName, "read_file");
        return { reply: "Verified fix on OpenAI after failover.", model: req.model };
      }
      throw new Error(`Incompatible provider used mid-run: ${req.providerId}`);
    },
  });

  try {
    const result = await runAutonomousAgentLoop(
      {
        userGoal: "Inspect main.ino and fix",
        sketchDir: "/tmp/sketch",
        autonomyMode: "auto",
        capability: getModelCapabilityProfile("groq", "openai/gpt-oss-120b"),
        signal: new AbortController().signal,
      },
      {
        isTauriRuntime: () => true,
        createCheckpoint: async () => null,
        runTool: async (name) => {
          if (name === "list_workspace_files") {
            return { toolName: name, success: true, output: { files: ["main.ino"] }, elapsedMs: 1 };
          }
          return {
            toolName: "read_file",
            success: true,
            output: { path: "main.ino", startLine: 1, endLine: 1, content: "void setup(){}" },
            elapsedMs: 1,
          };
        },
      }
    );
    assert.equal(result.status, "completed");
    assert.equal(result.autoSwitchedFrom, "Groq");
    assert.equal(result.providerName, "OpenAI");
    assert.deepEqual(
      providerCalls.map((c) => c.providerId),
      ["groq", "groq", "openai"]
    );
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});

test("runAutonomousAgentLoop preserves Gemini thought_signature across Groq <-> Gemini mid-run switches", async () => {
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
      gemini: {
        id: "gemini",
        name: "Google Gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        selectedModel: "gemini-3.8-flash",
        enabled: true,
        requiresKey: true,
      },
    },
  });

  const seenRequests = [];
  const restore = installTauriHarness({
    chatHandler: (req) => {
      seenRequests.push(structuredClone(req));
      if (req.providerId === "groq" && req.messages.length <= 2) {
        return {
          reply: "",
          model: req.model,
          toolCalls: [{ id: "g1", name: "read_file", arguments: { path: "radio_manager.cpp" } }],
        };
      }
      if (req.providerId === "groq") {
        throw new Error("HTTP 429 Too Many Requests");
      }
      if (req.providerId === "gemini") {
        const hasToolMsg = req.messages.some((m) => m.role === "tool");
        if (hasToolMsg && !req.messages.some((m) => m.toolCalls?.some((tc) => tc.id === "gem2"))) {
          return {
            reply: "",
            model: req.model,
            toolCalls: [
              {
                id: "gem2",
                name: "apply_patch",
                arguments: {
                  path: "radio_manager.cpp",
                  edits: [{ old_text: "old", new_text: "new" }],
                  summary: "Fix ConfigLoRa_t",
                },
                extraContent: { google: { thought_signature: "opaque_gem_midrun_sig" } },
              },
            ],
          };
        }
        const gemCall = req.messages
          .flatMap((m) => m.toolCalls || [])
          .find((tc) => tc.id === "gem2");
        assert.equal(gemCall?.extraContent?.google?.thought_signature, "opaque_gem_midrun_sig");
        return { reply: "Fixed via Gemini after Groq failover.", model: req.model };
      }
      throw new Error(`Unexpected provider ${req.providerId}`);
    },
  });

  try {
    const res = await runAutonomousAgentLoop(
      {
        userGoal: "Fix radio_manager.cpp",
        sketchDir: "/tmp/lora_switch",
        autonomyMode: "auto",
        capability: getModelCapabilityProfile("groq", "openai/gpt-oss-120b"),
        signal: new AbortController().signal,
      },
      {
        isTauriRuntime: () => true,
        createCheckpoint: async () => null,
        runTool: async (name) => {
          if (name === "list_workspace_files") {
            return { toolName: name, success: true, output: { files: ["radio_manager.cpp"] }, elapsedMs: 1 };
          }
          if (name === "read_file") {
            return {
              toolName: name,
              success: true,
              output: { path: "radio_manager.cpp", startLine: 1, endLine: 10, content: "old" },
              elapsedMs: 1,
            };
          }
          return {
            toolName: name,
            success: true,
            output: {
              success: true,
              path: "radio_manager.cpp",
              applied: true,
              changed: true,
              newContent: "new",
              originalContent: "old",
              verification: { compiled: true, success: true, diagnostics: [] },
            },
            elapsedMs: 2,
          };
        },
      }
    );
    assert.equal(res.status, "completed");
    assert.equal(res.autoSwitchedFrom, "Groq");
    assert.equal(res.providerId, "gemini");
    assert.ok(seenRequests.some((r) => r.providerId === "gemini"));
    const gemHistoryCall = res.historyMessages
      .flatMap((m) => m.toolCalls || [])
      .find((tc) => tc.id === "gem2");
    assert.equal(
      gemHistoryCall?.extraContent?.google?.thought_signature,
      "opaque_gem_midrun_sig"
    );
  } finally {
    restore();
    clearBackupHealthCacheForTests();
    setStorageForTests(undefined);
  }
});
