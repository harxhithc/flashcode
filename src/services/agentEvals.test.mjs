// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runAutonomousAgentLoop } from "./agent/loop/index.ts";
import { getModelCapabilityProfile } from "./providerAdapters/capabilities.ts";
import { validateChatPayloadBeforeSend } from "./providerAdapters/validation.ts";
import {
  evaluateDefinitionOfDone,
  formatDefinitionOfDoneReport,
} from "./agentMetrics.ts";

const EVALS_DIR = new URL("../../evals/agent/", import.meta.url);
const CAPABILITY_MATRIX_PATH = new URL("../../evals/rust-capability-matrix.json", import.meta.url);
const RUST_BRIDGE_PATH = fileURLToPath(
  new URL(
    `../../src-tauri/target/debug/agent_eval_bridge${process.platform === "win32" ? ".exe" : ""}`,
    import.meta.url
  )
);
const EDIT_TOOLS = new Set(["apply_patch", "propose_file_edit"]);
const evalRunMetrics = [];
const DEFAULT_PROVIDER = {
  id: "openai",
  model: "gpt-4o",
  baseUrl: "https://api.openai.com/v1",
};
const PROVIDER_DEFAULTS_BY_ID = {
  openai: { model: "gpt-4o", baseUrl: "https://api.openai.com/v1" },
  groq: { model: "openai/gpt-oss-120b", baseUrl: "https://api.groq.com/openai/v1" },
  google: {
    model: "gemini-3.8-flash",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  gemini: {
    model: "gemini-3.8-flash",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  claude: { model: "claude-3-7-sonnet-latest", baseUrl: "https://api.anthropic.com/v1" },
  anthropic: { model: "claude-3-7-sonnet-latest", baseUrl: "https://api.anthropic.com/v1" },
  ollama: { model: "qwen2.5-coder:32b", baseUrl: "http://localhost:11434/v1" },
  vllm: { model: "Qwen/Qwen2.5-Coder-32B-Instruct", baseUrl: "http://127.0.0.1:8000/v1" },
};

function hasRustEvalBridge() {
  if (existsSync(RUST_BRIDGE_PATH)) return true;
  if (process.env.FLASHCODE_REQUIRE_RUST_BRIDGE === "1") {
    throw new Error(
      `Missing Rust eval bridge at ${RUST_BRIDGE_PATH}. Run 'npm run build:eval-bridge' first.`
    );
  }
  return false;
}

function invokeRustEvalBridge(request) {
  const stdout = execFileSync(RUST_BRIDGE_PATH, [], {
    input: JSON.stringify(request),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

function normalizeRustEnumName(raw) {
  if (raw === "open_ai") return "openai";
  if (raw === "gemini_open_ai") return "gemini_openai";
  if (raw === "open_ai_reasoning_effort") return "openai_reasoning_effort";
  return raw;
}

function normalizeRustCapabilities(rustCaps) {
  return {
    protocolFamily: normalizeRustEnumName(rustCaps.protocolFamily),
    toolDialect: normalizeRustEnumName(rustCaps.toolDialect),
    requiresToolResultName: rustCaps.requiresToolResultName,
    maxTools: rustCaps.maxTools,
    schemaComplexity: rustCaps.schemaComplexity,
    supportsNativeTools: rustCaps.supportsNativeTools,
    supportsVision: rustCaps.supportsVision,
    contextWindow: rustCaps.contextWindow,
    maxOutputTokens: rustCaps.maxOutputTokens,
    smallModelMode: rustCaps.smallModelMode,
    supportsReasoningEffort: rustCaps.supportsReasoningEffort,
    supportsThinkingToggle: rustCaps.supportsThinkingToggle,
    thinkingControlDialect: normalizeRustEnumName(rustCaps.thinkingControlDialect),
    rateLimitProfile: rustCaps.rateLimitClass,
  };
}

function loadFixtures() {
  return readdirSync(EVALS_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((file) => ({
      file,
      fixture: JSON.parse(readFileSync(new URL(file, EVALS_DIR), "utf8")),
    }));
}

function resolveProvider(fixture, preferredProviderId, preferredModel) {
  const base = { ...DEFAULT_PROVIDER, ...(fixture.provider || {}) };
  if (!preferredProviderId && !preferredModel) return base;
  const pid = preferredProviderId || base.id;
  const preset = PROVIDER_DEFAULTS_BY_ID[pid.toLowerCase()] || {};
  return {
    id: pid,
    model: preferredModel || (pid === base.id ? base.model : preset.model || base.model),
    baseUrl: pid === base.id ? base.baseUrl : preset.baseUrl || base.baseUrl,
  };
}

/** Expands deterministic, compact fixture payloads without embedding huge literals. */
function materializeSpec(spec) {
  const output = spec.output ?? {};
  const repeat = typeof output.contentRepeat === "string" ? output.contentRepeat : "";
  const chars = Number(output.contentRepeatChars);
  if (!repeat || !Number.isFinite(chars) || chars <= 0) {
    return { ...spec, output };
  }
  const { contentRepeat: _repeat, contentRepeatChars: _chars, ...rest } = output;
  return {
    ...spec,
    output: {
      ...rest,
      content: repeat.repeat(Math.ceil(chars / repeat.length)).slice(0, Math.floor(chars)),
    },
  };
}

/**
 * Validates every outgoing provider payload with TS pre-send invariants AND
 * routes serialization/validation through the real Rust `serialize_provider_chat_payload`
 * and `validate_provider_payload` engine via `agent_eval_bridge`.
 */
function assertPayloadsWithRustBridge(outgoingPayloads, fixtureName, fixture) {
  const payloadChecks = [];
  const resolvedProviders = [];

  for (let i = 0; i < outgoingPayloads.length; i++) {
    const entry = outgoingPayloads[i];
    const provider = resolveProvider(fixture, entry.preferredProviderId, entry.preferredModel);
    resolvedProviders.push(provider);
    const context = `${fixtureName} outgoing payload ${i}`;
    assert.ok(
      Array.isArray(entry.messages) && entry.messages.length > 0,
      `${context}: messages must be a non-empty array`
    );

    const capabilities = getModelCapabilityProfile(
      provider.id,
      provider.model,
      provider.baseUrl
    );
    const maxTokens = Math.min(
      entry.turnOptions?.maxTokens ?? provider.maxTokens ?? 2048,
      capabilities.maxOutputTokens
    );
    const validation = validateChatPayloadBeforeSend({
      providerId: provider.id,
      baseUrl: provider.baseUrl,
      model: provider.model,
      messages: entry.messages,
      maxTokens,
      enableTools: capabilities.supportsNativeTools,
      allowedTools: entry.allowedTools,
    });
    assert.equal(
      validation.ok,
      true,
      `${context}: ${validation.ok ? "" : validation.error}`
    );

    payloadChecks.push({
      context,
      request: {
        providerId: provider.id,
        baseUrl: provider.baseUrl,
        model: provider.model,
        apiKey: null,
        messages: entry.messages,
        temperature: 0.2,
        maxTokens,
        enableTools: capabilities.supportsNativeTools,
        ...(capabilities.supportsNativeTools && entry.allowedTools
          ? { allowedTools: entry.allowedTools }
          : {}),
        ...(capabilities.supportsReasoningEffort && entry.turnOptions?.reasoningEffort
          ? { reasoningEffort: entry.turnOptions.reasoningEffort }
          : {}),
        stream: false,
      },
    });
  }

  if (!hasRustEvalBridge() || payloadChecks.length === 0) {
    return [];
  }

  const bridgeResp = invokeRustEvalBridge({ payloadChecks });
  assert.equal(bridgeResp.payloadResults.length, payloadChecks.length);

  return bridgeResp.payloadResults.map((res, idx) => {
    const provider = resolvedProviders[idx];
    const capabilities = normalizeRustCapabilities(res.capabilities);
    assert.equal(
      res.ok,
      true,
      `${res.context} failed Rust validate_provider_payload: ${res.error}`
    );
    assert.deepEqual(
      capabilities,
      getModelCapabilityProfile(provider.id, provider.model, provider.baseUrl),
      `${res.context}: TS/Rust capability drift for ${provider.id}/${provider.model}`
    );

    const body = res.body;
    const callNames = new Map();
    for (const message of body.messages || []) {
      if (message.role !== "assistant" || !Array.isArray(message.tool_calls)) continue;
      for (const toolCall of message.tool_calls) {
        assert.ok(toolCall.id?.trim(), `${res.context}: assistant tool call has empty id`);
        assert.ok(
          toolCall.function?.name?.trim(),
          `${res.context}: assistant tool call has empty name`
        );
        if (capabilities.toolDialect === "gemini_openai") {
          const sig = toolCall.extra_content?.google?.thought_signature;
          assert.ok(
            typeof sig === "string" && sig.trim().length > 0,
            `${res.context}: gemini tool call '${toolCall.id}' missing thought_signature`
          );
        } else {
          assert.equal(
            toolCall.extra_content,
            undefined,
            `${res.context}: non-Gemini provider leaked extra_content`
          );
        }
        assert.ok(
          !callNames.has(toolCall.id),
          `${res.context}: duplicate tool call id '${toolCall.id}'`
        );
        callNames.set(toolCall.id, toolCall.function.name);
      }
    }

    const resultIds = new Set();
    for (const message of body.messages || []) {
      if (message.role !== "tool") continue;
      assert.ok(message.tool_call_id?.trim(), `${res.context}: tool result missing tool_call_id`);
      assert.ok(
        callNames.has(message.tool_call_id),
        `${res.context}: orphan tool result '${message.tool_call_id}'`
      );
      assert.ok(
        !resultIds.has(message.tool_call_id),
        `${res.context}: duplicate tool result '${message.tool_call_id}'`
      );
      resultIds.add(message.tool_call_id);

      if (capabilities.requiresToolResultName) {
        assert.ok(
          message.name?.trim(),
          `${res.context}: provider '${provider.id}' requires a name on every tool result ('${message.tool_call_id}')`
        );
        assert.equal(
          message.name,
          callNames.get(message.tool_call_id),
          `${res.context}: tool result name does not match originating tool call`
        );
      }
    }

    for (const [id] of callNames) {
      assert.ok(
        resultIds.has(id),
        `${res.context}: assistant tool call '${id}' has no matching tool result`
      );
    }

    return body;
  });
}

for (const { file, fixture } of loadFixtures()) {
  test(`agent eval fixture: ${fixture.name} (${file})`, async () => {
    const queues = {};
    for (const [tool, specs] of Object.entries(fixture.toolResults || {})) {
      queues[tool] = specs.map((spec) => materializeSpec(spec));
    }

    let turn = 0;
    const calls = [];
    const traceEvents = [];
    const outgoingPayloads = [];

    const result = await runAutonomousAgentLoop(
      {
        ...fixture.params,
        signal: new AbortController().signal,
      },
      {
        isTauriRuntime: () => true,
        createCheckpoint: async () => null,
        onTraceEvent: (event) => traceEvents.push(event),
        callModel: async (
          messages,
          _signal,
          preferredProviderId,
          allowedTools,
          preferredModel,
          turnOptions
        ) => {
          outgoingPayloads.push({
            messages: messages.map((message) => structuredClone(message)),
            executedToolCalls: calls.length,
            preferredProviderId,
            preferredModel,
            allowedTools: allowedTools ? [...allowedTools] : undefined,
            turnOptions,
          });
          const next = fixture.turns[turn++];
          if (!next) {
            throw new Error(`Fixture '${fixture.name}' produced an unexpected extra model turn.`);
          }
          return { ok: true, ...next };
        },
        runTool: async (name, args) => {
          calls.push({ name, args });
          const queue = queues[name];
          if (!queue || queue.length === 0) {
            throw new Error(`Fixture '${fixture.name}' has no tool result for '${name}'.`);
          }
          const spec = queue.length > 1 ? queue.shift() : queue[0];
          return {
            toolName: name,
            success: spec.toolSuccess !== false,
            output: spec.output ?? {},
            ...(spec.error ? { error: spec.error } : {}),
            elapsedMs: 1,
          };
        },
      }
    );

    const outgoingChars = outgoingPayloads.reduce(
      (total, payload) => total + JSON.stringify(payload.messages).length,
      0
    );
    const runMetric = {
      name: fixture.name,
      steps: result.steps.length,
      status: result.status,
      filesChanged: (result.progress?.filesChanged ?? []).length,
      compileState: result.progress?.compileState ?? "not_run",
      passed: false,
      singleFileRepair: fixture.expect.repairClass === "single_file",
      deferredCompile:
        fixture.params.autonomyMode === "review" && (fixture.expect.pendingDiffs ?? 0) > 0,
      outgoingChars,
    };
    evalRunMetrics.push(runMetric);
    const bodies = assertPayloadsWithRustBridge(outgoingPayloads, fixture.name, fixture);

    assert.equal(result.status, fixture.expect.status, "unexpected run status");
    assert.equal(result.pendingDiffs.length, fixture.expect.pendingDiffs ?? 0);

    if (fixture.expect.stepsUsedAtMost !== undefined) {
      assert.ok(
        result.steps.length <= fixture.expect.stepsUsedAtMost,
        `fixture used ${result.steps.length} steps (max ${fixture.expect.stepsUsedAtMost})`
      );
    }

    if (fixture.expect.maxOutgoingChars !== undefined) {
      assert.ok(
        outgoingChars <= fixture.expect.maxOutgoingChars,
        `outgoing payloads used ${outgoingChars} chars (max ${fixture.expect.maxOutgoingChars})`
      );
    }

    if (fixture.expect.payloadCount !== undefined) {
      assert.equal(
        outgoingPayloads.length,
        fixture.expect.payloadCount,
        "unexpected outgoing provider payload count"
      );
    }

    if (fixture.expect.toolResultNamesByPayload !== undefined && bodies.length > 0) {
      const actualNames = bodies.map((body) =>
        body.messages
          .filter((message) => message.role === "tool")
          .map((message) => message.name ?? "")
      );
      assert.deepEqual(
        actualNames,
        fixture.expect.toolResultNamesByPayload,
        "tool result names in outgoing payload mismatch"
      );
    }

    if (fixture.expect.compactionObserved !== undefined) {
      const observed = outgoingPayloads.some(({ messages, executedToolCalls }) => {
        const hasCompactedContent = messages.some(
          (message) =>
            message.role === "tool" &&
            message.content.includes('"compacted":true')
        );
        const droppedToolPair =
          messages.filter((message) => message.role === "tool").length <
          executedToolCalls;
        return hasCompactedContent || droppedToolPair;
      });
      assert.equal(
        observed,
        fixture.expect.compactionObserved,
        "compaction observation mismatch"
      );
    }

    if (fixture.expect.toolSequence) {
      assert.deepEqual(
        calls.map((call) => call.name),
        fixture.expect.toolSequence,
        "unexpected tool sequence"
      );
    }

    if (fixture.expect.finalReplyIncludes) {
      assert.ok(
        result.finalReply.includes(fixture.expect.finalReplyIncludes),
        `final reply did not include '${fixture.expect.finalReplyIncludes}'`
      );
    }

    if (Array.isArray(fixture.expect.finalReplyIncludesAll)) {
      for (const token of fixture.expect.finalReplyIncludesAll) {
        assert.ok(
          result.finalReply.includes(token),
          `final reply did not include '${token}'`
        );
      }
    }

    if (fixture.expect.finalReplyExcludes) {
      assert.ok(
        !result.finalReply.includes(fixture.expect.finalReplyExcludes),
        `final reply unexpectedly included '${fixture.expect.finalReplyExcludes}'`
      );
    }

    if (fixture.expect.autoApplyAll !== undefined) {
      for (const call of calls.filter((entry) => EDIT_TOOLS.has(entry.name))) {
        assert.equal(
          call.args.auto_apply,
          fixture.expect.autoApplyAll,
          `${call.name} auto_apply mismatch`
        );
      }
    }

    if (fixture.expect.autoVerifyTrace !== undefined) {
      const hasAutoVerify = traceEvents.some((event) => event.autoVerify === true);
      assert.equal(hasAutoVerify, fixture.expect.autoVerifyTrace, "autoVerify trace mismatch");
    }

    if (fixture.expect.duplicateSkips !== undefined) {
      const skips = result.steps.filter(
        (step) => step.error === "Duplicate tool call skipped."
      ).length;
      assert.equal(skips, fixture.expect.duplicateSkips, "duplicate skip count mismatch");
    }

    if (fixture.expect.filesChanged !== undefined) {
      assert.deepEqual(
        result.progress?.filesChanged ?? [],
        fixture.expect.filesChanged,
        "filesChanged mismatch"
      );
    }

    if (fixture.expect.unchangedDiagnosticCount !== undefined) {
      assert.equal(
        result.progress?.unchangedDiagnosticCount,
        fixture.expect.unchangedDiagnosticCount,
        "unchangedDiagnosticCount mismatch"
      );
    }

    if (fixture.expect.repeatedSemanticCallCount !== undefined) {
      assert.equal(
        result.progress?.repeatedSemanticCallCount,
        fixture.expect.repeatedSemanticCallCount,
        "repeatedSemanticCallCount mismatch"
      );
    }

    if (fixture.expect.loopBreakerActions !== undefined) {
      const actions = traceEvents
        .filter((event) => event.type === "loop_breaker")
        .map((event) => event.action);
      assert.deepEqual(actions, fixture.expect.loopBreakerActions, "loop_breaker actions mismatch");
    }

    if (Array.isArray(fixture.expect.geminiThoughtSignatures) && bodies.length > 0) {
      const lastBody = bodies[bodies.length - 1];
      const sentSigs = lastBody.messages
        .filter((m) => m.role === "assistant" && Array.isArray(m.tool_calls))
        .flatMap((m) =>
          m.tool_calls.map((tc) => tc.extra_content?.google?.thought_signature ?? "")
        );
      assert.deepEqual(
        sentSigs,
        fixture.expect.geminiThoughtSignatures,
        "Gemini thought_signature sequence mismatch"
      );
    }

    if (Array.isArray(fixture.expect.patchArgsInclude)) {
      const serializedPatches = calls
        .filter((entry) => EDIT_TOOLS.has(entry.name))
        .map((entry) => JSON.stringify(entry.args))
        .join("\n");
      for (const token of fixture.expect.patchArgsInclude) {
        assert.ok(
          serializedPatches.includes(token),
          `patch arguments did not include '${token}'`
        );
      }
    }

    runMetric.passed = true;
  });
}

test("Single capability source: TS getModelCapabilityProfile matches Rust resolve_provider_capabilities across all providers", () => {
  const snapshot = JSON.parse(readFileSync(CAPABILITY_MATRIX_PATH, "utf8"));
  assert.ok(Array.isArray(snapshot) && snapshot.length >= 16);

  let matrix = snapshot;
  if (hasRustEvalBridge()) {
    const live = invokeRustEvalBridge({
      capabilityChecks: snapshot.map((item) => ({
        providerId: item.providerId,
        model: item.model,
        baseUrl: item.baseUrl,
      })),
    });
    assert.deepEqual(
      live.capabilityResults,
      snapshot,
      "evals/rust-capability-matrix.json is out of sync with Rust resolve_provider_capabilities"
    );
    matrix = live.capabilityResults;
  }

  for (const entry of matrix) {
    const rustCaps = normalizeRustCapabilities(entry.capabilities);
    const tsCaps = getModelCapabilityProfile(entry.providerId, entry.model, entry.baseUrl);
    assert.deepEqual(
      tsCaps,
      rustCaps,
      `Capability drift detected between TS and Rust for ${entry.providerId}/${entry.model}`
    );
  }
});

test("Rust wire bridge: parse_provider_chat_response round-trips through serialize_provider_chat_payload across Groq <-> Gemini", () => {
  if (!hasRustEvalBridge()) {
    return;
  }

  const parsed = invokeRustEvalBridge({
    responseParseChecks: [
      {
        context: "gemini_tool_call",
        isAnthropic: false,
        isOllama: false,
        rawResponse: {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "gem_call_1",
                    type: "function",
                    extra_content: { google: { thought_signature: "sig_roundtrip_1" } },
                    function: {
                      name: "read_file",
                      arguments: JSON.stringify({ path: "radio_manager.cpp" }),
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      {
        context: "groq_harmony_tool_call",
        isAnthropic: false,
        isOllama: false,
        rawResponse: {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: "groq_call_2",
                    type: "function",
                    function: {
                      name: "apply_patch",
                      arguments: JSON.stringify({ path: "radio_manager.cpp", summary: "Fix" }),
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  });

  const gemCall = parsed.responseParseResults[0].toolCalls[0];
  const groqCall = parsed.responseParseResults[1].toolCalls[0];
  assert.equal(gemCall.extraContent.google.thought_signature, "sig_roundtrip_1");
  assert.equal(groqCall.extraContent, undefined);

  const mixedMessages = [
    { role: "user", content: "Fix SX1278::begin" },
    { role: "assistant", content: "", toolCalls: [gemCall] },
    { role: "tool", toolCallId: gemCall.id, toolName: "read_file", content: "{}" },
    { role: "assistant", content: "", toolCalls: [groqCall] },
    { role: "tool", toolCallId: groqCall.id, toolName: "apply_patch", content: "{}" },
  ];

  const serialized = invokeRustEvalBridge({
    payloadChecks: [
      {
        context: "handoff_to_groq",
        request: {
          providerId: "groq",
          baseUrl: "https://api.groq.com/openai/v1",
          model: "openai/gpt-oss-120b",
          messages: mixedMessages,
          maxTokens: 2048,
          enableTools: true,
        },
      },
      {
        context: "handoff_to_gemini",
        request: {
          providerId: "google",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          model: "gemini-3.8-flash",
          messages: mixedMessages,
          maxTokens: 2048,
          enableTools: true,
        },
      },
    ],
  });

  const groqPayload = serialized.payloadResults[0];
  const gemPayload = serialized.payloadResults[1];
  assert.equal(groqPayload.ok, true);
  assert.equal(gemPayload.ok, true);
  assert.equal(groqPayload.body.messages[1].tool_calls[0].extra_content, undefined);
  assert.equal(groqPayload.body.messages[2].name, "read_file");
  assert.equal(
    gemPayload.body.messages[1].tool_calls[0].extra_content.google.thought_signature,
    "sig_roundtrip_1"
  );
  assert.equal(
    gemPayload.body.messages[3].tool_calls[0].extra_content.google.thought_signature,
    "skip_thought_signature_validator"
  );
});

after(() => {
  const report = evaluateDefinitionOfDone(evalRunMetrics);
  const text = formatDefinitionOfDoneReport(report);
  // eslint-disable-next-line no-console
  console.log(`\n${text}\n`);
  try {
    writeFileSync(join(tmpdir(), "flashcode-agent-eval-metrics.json"), JSON.stringify(report, null, 2));
  } catch {
    // Metrics artifact is best-effort; the assertion below is the real gate.
  }
  assert.ok(report.ok, `Definition-of-Done targets failed:\n${report.failures.join("\n")}`);
});
