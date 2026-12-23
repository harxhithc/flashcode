import test from "node:test";
import assert from "node:assert/strict";
import {
  getModelCapabilityProfile,
  selectCompatibleSwitchTargets,
  selectCompatibleToolsForCapability,
  validateChatPayloadBeforeSend,
} from "../ai.ts";
import {
  estimateRequestTokens,
  estimateToolSchemaTokens,
  planRequestBudget,
} from "./budget.ts";
import { ALL_AGENT_TOOL_NAMES } from "../agent/toolPolicy.ts";

test("selectCompatibleSwitchTargets offers only tool-capable models that accept the active transcript", () => {
  const transcript = [
    { role: "user", content: "Fix main.ino" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "main.ino" } }],
    },
    { role: "tool", toolCallId: "call_1", toolName: "read_file", content: "void setup(){}" },
  ];

  const targets = selectCompatibleSwitchTargets({
    providers: [
      {
        id: "ollama",
        name: "Ollama",
        baseUrl: "http://localhost:11434/v1",
        selectedModel: "qwen2.5-coder:7b",
        enabled: true,
      },
      {
        id: "openai",
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        selectedModel: "gpt-4o",
        enabled: true,
      },
      {
        id: "groq",
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        selectedModel: "openai/gpt-oss-120b",
        enabled: false,
      },
    ],
    messages: transcript,
    candidateModelsByProvider: {
      ollama: [
        { id: "qwen2.5-coder:7b", name: "Qwen 7B" },
        { id: "qwen2.5-coder:32b", name: "Qwen 32B" },
      ],
      openai: [
        { id: "gpt-4o", name: "GPT-4o" },
        { id: "gpt-4o-mini", name: "GPT-4o mini" },
      ],
    },
  });

  assert.deepEqual(
    targets.map((target) => target.id),
    ["ollama", "openai"]
  );
  const ollama = targets[0];
  assert.equal(ollama?.defaultModel, "qwen2.5-coder:32b");
  assert.deepEqual(
    ollama?.models.map((model) => model.id),
    ["qwen2.5-coder:32b"]
  );
  assert.deepEqual(
    targets[1]?.models.map((model) => model.id),
    ["gpt-4o", "gpt-4o-mini"]
  );
});

test("validateChatPayloadBeforeSend and selectCompatibleToolsForCapability enforce pre-send invariants", () => {
  const groqHarmony = getModelCapabilityProfile(
    "groq",
    "openai/gpt-oss-120b",
    "https://api.groq.com/openai/v1"
  );
  const badHarmony = validateChatPayloadBeforeSend({
    providerId: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    messages: [
      { role: "user", content: "Fix" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "main.ino" } }],
      },
      { role: "tool", toolCallId: "c1", content: "void setup(){}" },
    ],
    maxTokens: 2048,
    enableTools: true,
  });
  assert.equal(badHarmony.ok, false);
  assert.match(badHarmony.error, /toolName|tool names/i);

  const ollamaSmall = getModelCapabilityProfile("ollama", "qwen2.5-coder:7b");
  assert.equal(
    selectCompatibleToolsForCapability([...ALL_AGENT_TOOL_NAMES], ollamaSmall),
    undefined
  );

  const capped = selectCompatibleToolsForCapability([...ALL_AGENT_TOOL_NAMES], {
    ...groqHarmony,
    maxTools: 6,
  });
  assert.equal(capped?.length, 6);
  assert.ok(capped?.includes("read_file"));
  assert.ok(capped?.includes("compile_active_sketch"));

  // Reasoning effort capability gating
  assert.equal(groqHarmony.supportsReasoningEffort, true);
  assert.equal(
    getModelCapabilityProfile("openai", "o3-mini", "https://api.openai.com/v1").supportsReasoningEffort,
    true
  );
  assert.equal(
    getModelCapabilityProfile("gemini", "gemini-3.8-flash", "https://generativelanguage.googleapis.com/v1beta/openai").supportsReasoningEffort,
    true
  );
  assert.equal(
    getModelCapabilityProfile("openai", "gpt-4o", "https://api.openai.com/v1").supportsReasoningEffort,
    false
  );
  assert.equal(
    getModelCapabilityProfile("groq", "llama-3.3-70b-versatile", "https://api.groq.com/openai/v1").supportsReasoningEffort,
    false
  );
});

test("free_fast preflight budget accounts for tool schemas, messages, and maxTokens", () => {
  const groqHarmony = getModelCapabilityProfile(
    "groq",
    "openai/gpt-oss-120b",
    "https://api.groq.com/openai/v1"
  );
  const compactTools = ["read_file", "apply_patch"];
  const largeContent = "x".repeat(20_000);
  const withTools = estimateRequestTokens({
    capability: groqHarmony,
    messages: [{ role: "user", content: largeContent }],
    maxTokens: 2048,
    enableTools: true,
    allowedTools: compactTools,
  });
  const withoutTools = estimateRequestTokens({
    capability: groqHarmony,
    messages: [{ role: "user", content: largeContent }],
    maxTokens: 2048,
    enableTools: false,
  });
  assert.ok(withTools > withoutTools);
  assert.ok(estimateToolSchemaTokens(groqHarmony, true, compactTools) > 500);

  const rejected = validateChatPayloadBeforeSend({
    providerId: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    messages: [{ role: "user", content: largeContent }],
    maxTokens: 2048,
    enableTools: true,
    allowedTools: compactTools,
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /token budget|TPM/i);

  const plan = planRequestBudget({
    capability: groqHarmony,
    messages: [{ role: "user", content: largeContent }],
    maxTokens: 2048,
    enableTools: true,
    allowedTools: compactTools,
  });
  assert.equal(plan.requestLimit, 8_000);
  assert.ok(plan.toolTokens > 500);
  assert.ok(plan.maxTokens <= 2048);
  assert.ok(plan.messageTokenBudget > 0);

  const accepted = validateChatPayloadBeforeSend({
    providerId: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    messages: [{ role: "user", content: "Fix main.ino" }],
    maxTokens: 2048,
    enableTools: true,
    allowedTools: compactTools,
  });
  assert.equal(accepted.ok, true, accepted.ok ? "" : accepted.error);
});
