// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import assert from "node:assert/strict";
import test from "node:test";
import {
  enforceImagePayloadBudget,
  formatDirectProviderPayload,
  imagePayloadBytes,
  stripDataUriPrefix,
} from "./payload.ts";

test("stripDataUriPrefix removes data URI header and leaves raw base64 untouched", () => {
  assert.equal(stripDataUriPrefix("data:image/jpeg;base64,/9j/4AAQ"), "/9j/4AAQ");
  assert.equal(stripDataUriPrefix("RAWBASE64=="), "RAWBASE64==");
  assert.equal(
    imagePayloadBytes({ mimeType: "image/png", dataUri: "data:image/png;base64,ABCDEF" }),
    6
  );
});

test("enforceImagePayloadBudget accepts up to maxBytes and maxImages in order", () => {
  const mk = (len) => ({
    mimeType: "image/png",
    dataUri: `data:image/png;base64,${"x".repeat(len)}`,
  });

  const exact = enforceImagePayloadBudget([mk(10), mk(10)], 20, 4);
  assert.equal(exact.images.length, 2);
  assert.equal(exact.dropped.length, 0);
  assert.equal(exact.totalBytes, 20);

  const overflow = enforceImagePayloadBudget([mk(10), mk(15), mk(8)], 20, 4);
  assert.equal(overflow.images.length, 2);
  assert.equal(overflow.dropped.length, 1);
  assert.equal(overflow.totalBytes, 18);

  const countCap = enforceImagePayloadBudget([mk(2), mk(2), mk(2)], 100, 2);
  assert.equal(countCap.images.length, 2);
  assert.equal(countCap.dropped.length, 1);
});

test("formatDirectProviderPayload handles OpenAI reasoning, OpenRouter fallbacks, and LM Studio thinking", () => {
  const msgs = [{ role: "user", content: "Check timer PWM" }];

  const o3 = formatDirectProviderPayload(
    "openai",
    "https://api.openai.com/v1",
    "o3-mini",
    msgs,
    0.5,
    2048,
    { thinkingMode: "off" }
  );
  assert.equal(o3.body.max_completion_tokens, 2048);
  assert.equal(o3.body.max_tokens, undefined);
  assert.equal(o3.body.reasoning_effort, "low");

  const or = formatDirectProviderPayload(
    "openrouter",
    "https://openrouter.ai/api/v1",
    "anthropic/claude-sonnet-4",
    msgs,
    0.3,
    1024,
    {
      thinkingMode: "high",
      fallbackModels: ["anthropic/claude-sonnet-4", "openai/gpt-4o-mini"],
      openrouterProvider: { sort: "latency", allow_fallbacks: false },
    }
  );
  assert.deepEqual(or.body.reasoning, { enabled: true, effort: "high" });
  assert.deepEqual(or.body.models, ["anthropic/claude-sonnet-4", "openai/gpt-4o-mini"]);
  assert.deepEqual(or.body.provider, { sort: "latency", allow_fallbacks: false });

  const lms = formatDirectProviderPayload(
    "lmstudio",
    "http://localhost:1234/v1",
    "qwen3.5-4b",
    msgs,
    0.2,
    512,
    { thinkingMode: "off" }
  );
  assert.deepEqual(lms.body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(lms.body.reasoning_effort, "none");
});
