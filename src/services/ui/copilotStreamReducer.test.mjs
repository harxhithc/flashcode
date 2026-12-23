import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTraceEventPayload,
  finalizeStreamingErrorMessages,
  formatReasoningStreamNotice,
  formatRetryStatusNotice,
  mergeLocalCapabilityOverride,
  noticeForStreamPhase,
  reduceAiStreamDelta,
  stopStreamingFlags,
  upsertActionInMessages,
} from "./copilotStreamReducer.ts";

function makeFakeThinkParser() {
  let inThink = false;
  return {
    push(chunk) {
      let visibleDelta = "";
      let reasoningDelta = "";
      let rest = chunk;
      while (rest.length > 0) {
        if (!inThink) {
          const i = rest.indexOf("<think>");
          if (i >= 0) {
            visibleDelta += rest.slice(0, i);
            rest = rest.slice(i + 7);
            inThink = true;
          } else {
            visibleDelta += rest;
            break;
          }
        } else {
          const i = rest.indexOf("</think>");
          if (i >= 0) {
            reasoningDelta += rest.slice(0, i);
            rest = rest.slice(i + 8);
            inThink = false;
          } else {
            reasoningDelta += rest;
            break;
          }
        }
      }
      return { visibleDelta, reasoningDelta };
    },
    flush() {
      return { visibleDelta: "", reasoningDelta: "" };
    },
  };
}

test("reduceAiStreamDelta handles turnStart, reasoning, inline think tags, tool calls, and usage stats", () => {
  const parser = makeFakeThinkParser();
  let messages = [
    { id: "m1", text: "stale", isStreaming: true, reasoningText: "prev" },
    { id: "m0", text: "done", isStreaming: false },
  ];

  // turnStart clears text and sets separator flag
  const tStart = reduceAiStreamDelta(
    messages,
    { delta: "", isToolCall: false, turnStart: true, phase: "prompt_processing", elapsedMs: 120 },
    { thinkParser: parser, needsReasoningTurnSeparator: false, currentStreamNotice: null }
  );
  assert.equal(tStart.resetParser, true);
  assert.equal(tStart.needsReasoningTurnSeparator, true);
  assert.equal(tStart.clearRetryNotice, true);
  assert.equal(tStart.streamNotice, "Processing prompt...");
  assert.equal(tStart.messages[0]?.text, "");
  assert.equal(tStart.messages[1]?.text, "done");
  messages = tStart.messages;

  // reasoning chunk inserts double newline separator after previous turn reasoning
  const r1 = reduceAiStreamDelta(
    messages,
    {
      delta: "",
      reasoningDelta: "Checking pinout",
      isToolCall: false,
      turnStart: false,
      phase: "reasoning",
      tokenCount: 20,
      elapsedMs: 2000,
    },
    {
      thinkParser: parser,
      needsReasoningTurnSeparator: tStart.needsReasoningTurnSeparator,
      currentStreamNotice: tStart.streamNotice,
    }
  );
  assert.equal(r1.needsReasoningTurnSeparator, false);
  assert.equal(r1.messages[0]?.reasoningText, "prev\n\nChecking pinout");
  assert.equal(r1.messages[0]?.streamStats?.tokensPerSec, 10);
  assert.equal(r1.streamNotice, "Reasoning · 20 tok (10.0 tok/s)...");
  messages = r1.messages;

  // inline <think> tags inside delta split into reasoning vs visible text
  const inline = reduceAiStreamDelta(
    messages,
    {
      delta: "<think>hidden</think>Hello!",
      isToolCall: false,
      turnStart: false,
    },
    { thinkParser: parser, needsReasoningTurnSeparator: false, currentStreamNotice: r1.streamNotice }
  );
  assert.equal(inline.messages[0]?.reasoningText, "prev\n\nChecking pinouthidden");
  assert.equal(inline.messages[0]?.text, "Hello!");
  assert.equal(inline.streamNotice, "Streaming response...");

  // tool_call notice leaves message text intact
  const tc = reduceAiStreamDelta(
    inline.messages,
    { delta: "", isToolCall: true, toolName: "read_file", turnStart: false },
    { thinkParser: parser, needsReasoningTurnSeparator: false, currentStreamNotice: inline.streamNotice }
  );
  assert.equal(tc.streamNotice, "Preparing read_file...");
  assert.equal(tc.messages, inline.messages);
});

test("notice helpers format retry, reasoning, and phase labels accurately", () => {
  assert.equal(formatReasoningStreamNotice(), "Reasoning...");
  assert.equal(formatReasoningStreamNotice(12, 300), "Reasoning · 12 tok...");
  assert.equal(formatReasoningStreamNotice(10, 2000), "Reasoning · 10 tok (5.0 tok/s)...");
  assert.equal(noticeForStreamPhase("resolving_model"), "Resolving model...");
  assert.equal(noticeForStreamPhase("queued"), "Waiting for local model slot...");
  assert.equal(noticeForStreamPhase("generating"), "Streaming response...");
  assert.equal(noticeForStreamPhase("unknown"), null);
  assert.equal(
    formatRetryStatusNotice(
      { attempt: 1, maxRetries: 3, delayMs: 2100, reason: "rate limit" },
      "Groq"
    ),
    "Groq: rate limit — retrying in 3s (1/3)..."
  );
});

test("upsertActionInMessages, finalizeStreamingErrorMessages, and stopStreamingFlags work cleanly", () => {
  const msgs = [
    { id: "m1", role: "flash", text: "", isStreaming: true },
    { id: "m2", role: "flash", text: "partial", isStreaming: true },
  ];
  const withAct = upsertActionInMessages(msgs, "m2", { id: "a1", label: "run" });
  assert.equal(withAct[1]?.actions?.length, 1);
  const updatedAct = upsertActionInMessages(withAct, "m2", { id: "a1", label: "done" });
  assert.equal(updatedAct[1]?.actions?.length, 1);
  assert.equal(updatedAct[1]?.actions?.[0]?.label, "done");

  const errored = finalizeStreamingErrorMessages(updatedAct, {
    id: "err",
    role: "flash",
    text: "boom",
  });
  assert.equal(errored.some((m) => m.id === "m1"), false);
  assert.equal(errored.find((m) => m.id === "m2")?.isStreaming, false);
  assert.equal(errored[errored.length - 1]?.id, "err");

  const stopped = stopStreamingFlags([{ isStreaming: true }, { isStreaming: false }]);
  assert.equal(stopped[0]?.isStreaming, false);
});

test("mergeLocalCapabilityOverride and buildTraceEventPayload preserve exact metrics", () => {
  const merged = mergeLocalCapabilityOverride(
    { contextWindow: 8192, supportsVision: false, smallModelMode: false },
    { contextWindow: 32768, supportsVision: true, thinkingControlDialect: "qwen3_chat_template" }
  );
  assert.deepEqual(merged, {
    contextWindow: 32768,
    supportsVision: true,
    smallModelMode: false,
    thinkingControlDialect: "qwen3_chat_template",
  });

  const trace = buildTraceEventPayload("run-1", {
    type: "model_turn",
    stepIndex: 2,
    timestamp: 12345,
    providerName: "LM Studio",
    model: "qwen3.5-4b",
    elapsedMs: 2000,
    completionTokens: 20,
    promptTokens: 50,
    cachedTokens: 30,
    ttftMs: 400,
    thinkingMode: "off",
    status: "ok",
    title: "done",
  });
  assert.equal(trace.runId, "run-1");
  assert.equal(trace.tokensPerSecX10, 100);
  assert.equal(trace.resultSummary, "ok — done");
  assert.equal(trace.thinkingMode, "off");
});
