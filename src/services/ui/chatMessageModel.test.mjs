import assert from "node:assert/strict";
import test from "node:test";
import {
  formatElapsedMs,
  formatFooterStatsLabel,
  formatShortProviderModel,
  formatTokenCountCompact,
  isLongUserMessageText,
  isPendingEmptyStreamMessage,
  parseCodeFenceBlock,
  resolveActionFallbackText,
} from "./chatMessageModel.ts";

test("formatting helpers render elapsed time, tokens, and provider labels accurately", () => {
  assert.equal(formatElapsedMs(450), "450ms");
  assert.equal(formatElapsedMs(2340), "2.3s");
  assert.equal(formatTokenCountCompact(42), "42");
  assert.equal(formatTokenCountCompact(1500), "1.5k");
  assert.equal(formatTokenCountCompact(2_500_000), "2.5M");
  assert.equal(formatShortProviderModel("LM Studio", "org/qwen3.5-4b"), "LM Studio · qwen3.5-4b");
  assert.equal(formatShortProviderModel("Groq", undefined), "Groq");
  assert.equal(formatShortProviderModel(undefined, "org/model"), "model");
});

test("footer stats and long message detection handle streaming and steps properly", () => {
  assert.equal(isLongUserMessageText("flash", "a".repeat(500)), false);
  assert.equal(isLongUserMessageText("user", "short"), false);
  assert.equal(isLongUserMessageText("user", "1\n2\n3\n4\n5"), true);

  assert.equal(
    formatFooterStatsLabel({
      isFlash: true,
      isStreaming: false,
      stepsCount: 0,
      tokenUsage: { promptTokens: 100, completionTokens: 50, cachedTokens: 80 },
      streamStats: { elapsedMs: 2000, tokensPerSec: 25.0 },
    }),
    "150 tok (80 cached) · 2.0s · 25.0 tok/s"
  );
  assert.equal(
    formatFooterStatsLabel({
      isFlash: true,
      isStreaming: true,
      stepsCount: 0,
      tokenUsage: { promptTokens: 100, completionTokens: 50 },
    }),
    null
  );
  assert.equal(
    formatFooterStatsLabel({
      isFlash: true,
      isStreaming: false,
      stepsCount: 2,
      tokenUsage: { promptTokens: 100, completionTokens: 50 },
      streamStats: { elapsedMs: 2000, tokensPerSec: 12.3 },
    }),
    "12.3 tok/s"
  );
});

test("pending stream check, action fallback text, and code fence parsing behave accurately", () => {
  assert.equal(
    isPendingEmptyStreamMessage({ role: "flash", isStreaming: true, text: "   " }, undefined),
    true
  );
  assert.equal(
    isPendingEmptyStreamMessage({ role: "flash", isStreaming: true, text: "" }, "Reasoning..."),
    false
  );
  assert.equal(
    isPendingEmptyStreamMessage({ role: "flash", isStreaming: true, text: "", reasoningText: "x" }),
    false
  );

  assert.equal(
    resolveActionFallbackText({ isStreaming: false, actions: [{ type: "edit_code" }], stepsCount: 0 }),
    "Updated sketch ready in your editor."
  );
  assert.equal(
    resolveActionFallbackText({ isStreaming: false, actions: [{ type: "compile" }], stepsCount: 0 }),
    "Verifying firmware compilation..."
  );
  assert.equal(
    resolveActionFallbackText({ isStreaming: false, actions: [{ type: "flash" }], stepsCount: 0 }),
    "Uploading firmware to board..."
  );
  assert.equal(resolveActionFallbackText({ isStreaming: false, stepsCount: 1 }), "Completed workspace inspection.");
  assert.equal(resolveActionFallbackText({ isStreaming: true, stepsCount: 0 }), "");

  const cpp = parseCodeFenceBlock("```cpp\nvoid setup() {}\n```");
  assert.equal(cpp.lang, "cpp");
  assert.equal(cpp.codeBody, "void setup() {}");
  assert.equal(cpp.isApplyableLanguage, true);

  const plain = parseCodeFenceBlock("```\nint x = 1;\n```");
  assert.equal(plain.lang, "cpp");
  assert.equal(plain.codeBody, "int x = 1;");
});
