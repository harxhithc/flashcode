// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import assert from "node:assert/strict";
import test from "node:test";
import { ATTACHMENT_LIMITS } from "./attachments/limits.ts";
import {
  dedupeChunks,
  formatAttachmentChunksContext,
} from "./attachments/chunks.ts";
import {
  enforceImagePayloadBudget,
  formatDirectProviderPayload,
  imagePayloadBytes,
} from "./attachments/payload.ts";
import { modelSupportsVision as supportsVisionModel } from "./providerAdapters/detection.ts";

test("formatAttachmentChunksContext formats inline and cited PDF chunks", () => {
  const ctx = formatAttachmentChunksContext(
    [
      {
        id: "att-1",
        fileName: "pins.md",
        filePath: "/tmp/pins.md",
        kind: "text",
        sizeBytes: 32,
        chunkCount: 1,
        summary: "TEXT",
        inlineText: "LED on GPIO2",
      },
    ],
    [
      {
        id: "att-2-c0",
        attachmentId: "att-2",
        fileName: "esp32_s3.pdf",
        page: 14,
        chunkIndex: 0,
        text: "ADC1 channels reside on GPIO1-GPIO10.",
      },
    ]
  );

  assert.ok(ctx.includes("[Source: pins.md]\nLED on GPIO2"));
  assert.ok(ctx.includes("[Source: esp32_s3.pdf, Page 14]\nADC1 channels reside on GPIO1-GPIO10."));
});

test("supportsVisionModel distinguishes vision models from text-only models", () => {
  assert.equal(supportsVisionModel("openai", "gpt-4o-mini"), true);
  assert.equal(supportsVisionModel("anthropic", "claude-3-5-sonnet-latest"), true);
  assert.equal(supportsVisionModel("ollama", "llava:13b"), true);
  assert.equal(supportsVisionModel("ollama", "qwen2.5-coder:7b"), false);
  assert.equal(supportsVisionModel("groq", "llama-3.3-70b-versatile"), false);
});

test("formatDirectProviderPayload builds provider-native vision blocks", () => {
  const sampleMsgs = [
    { role: "system", content: "Sys" },
    {
      role: "user",
      content: "Check wiring",
      images: [{ mimeType: "image/png", dataUri: "data:image/png;base64,AAAA" }],
    },
  ];

  const openai = formatDirectProviderPayload("openai", "https://api.openai.com/v1", "gpt-4o", sampleMsgs);
  const openaiUser = openai.body.messages[1];
  assert.equal(openaiUser?.content[1]?.type, "image_url");

  const anthropic = formatDirectProviderPayload(
    "anthropic",
    "https://api.anthropic.com",
    "claude-3-5-sonnet",
    sampleMsgs
  );
  assert.equal(anthropic.isAnthropic, true);
  assert.equal(anthropic.body.system, "Sys");
  const anthUser = anthropic.body.messages[0];
  assert.equal(anthUser?.content[1]?.type, "image");
  assert.equal(anthUser?.content[1]?.source?.data, "AAAA");

  const ollama = formatDirectProviderPayload(
    "ollama",
    "http://127.0.0.1:11434/v1",
    "llava",
    sampleMsgs
  );
  assert.equal(ollama.isOllama, true);
  assert.equal(ollama.url, "http://127.0.0.1:11434/api/chat");
  const ollamaUser = ollama.body.messages[1];
  assert.deepEqual(ollamaUser?.images, ["AAAA"]);
});

test("formatAttachmentChunksContext enforces the global 16 KB context budget", () => {
  const pdfs = Array.from({ length: 6 }, (_, i) => ({
    id: `pdf-${i}`,
    fileName: `ds_${i}.pdf`,
    filePath: `/tmp/ds_${i}.pdf`,
    kind: "pdf",
    sizeBytes: 1024,
    chunkCount: 10,
    summary: "PDF",
  }));
  const notes = Array.from({ length: 6 }, (_, i) => ({
    id: `md-${i}`,
    fileName: `note_${i}.md`,
    filePath: `/tmp/note_${i}.md`,
    kind: "text",
    sizeBytes: 7500,
    chunkCount: 1,
    summary: "TEXT",
    inlineText: `note ${i} `.repeat(1000),
  }));
  const chunks = Array.from({ length: 36 }, (_, i) => ({
    id: `pdf-${i % 6}-c${i}`,
    attachmentId: `pdf-${i % 6}`,
    fileName: `ds_${i % 6}.pdf`,
    page: 100 + i,
    chunkIndex: i,
    text: `register ${i} timing table `.repeat(100),
  }));

  const ctx = formatAttachmentChunksContext([...pdfs, ...notes], chunks);
  assert.ok(ctx.length <= ATTACHMENT_LIMITS.maxContextChars, `context length ${ctx.length}`);
  // Highest-relevance (first ranked) chunks win space over inline notes.
  assert.ok(ctx.includes("[Source: ds_0.pdf, Page 100]"));
});

test("formatAttachmentChunksContext deduplicates repeated chunks", () => {
  const chunk = {
    id: "dup-1",
    attachmentId: "att",
    fileName: "ds.pdf",
    page: 7,
    chunkIndex: 0,
    text: "GPIO21 is SPI CLK.",
  };
  const ctx = formatAttachmentChunksContext([], [chunk, { ...chunk }, { ...chunk }]);
  assert.equal(ctx.split("[Source: ds.pdf, Page 7]").length - 1, 1);
  assert.equal(dedupeChunks([chunk, chunk]).length, 1);
});

test("enforceImagePayloadBudget caps aggregate base64 bytes and image count", () => {
  const makeImage = (byteLen) => ({
    mimeType: "image/png",
    dataUri: `data:image/png;base64,${"A".repeat(byteLen)}`,
  });
  assert.equal(imagePayloadBytes(makeImage(10)), 10);

  const threeMb = 3 * 1024 * 1024;
  const budget = enforceImagePayloadBudget([
    makeImage(threeMb),
    makeImage(threeMb),
    makeImage(threeMb),
    makeImage(threeMb),
  ]);
  assert.equal(budget.images.length, 2); // 8 MB aggregate cap
  assert.equal(budget.dropped.length, 2);
  assert.ok(budget.totalBytes <= ATTACHMENT_LIMITS.maxAggregateImageBytes);

  const tooMany = enforceImagePayloadBudget(
    Array.from({ length: 6 }, () => makeImage(16)),
    8 * 1024 * 1024,
    4
  );
  assert.equal(tooMany.images.length, 4);
  assert.equal(tooMany.dropped.length, 2);
});

test("follow-up queries preserve access to top-ranked datasheet chunks without cross-turn suppression", () => {
  const doc = {
    id: "att-1",
    fileName: "esp32.pdf",
    filePath: "/tmp/esp32.pdf",
    kind: "pdf",
    sizeBytes: 4096,
    chunkCount: 20,
    summary: "PDF",
  };
  const topChunk = {
    id: "att-1-c12",
    attachmentId: "att-1",
    fileName: "esp32.pdf",
    page: 347,
    chunkIndex: 12,
    text: "GPIO21 is SPI_CLK at 40 MHz.",
  };

  const turn1 = formatAttachmentChunksContext([doc], [topChunk]);
  const turn2 = formatAttachmentChunksContext([doc], [topChunk]);
  assert.ok(turn1.includes("Page 347"));
  assert.ok(turn2.includes("Page 347"));
});

test("formatDirectProviderPayload emits provider-accurate reasoning controls across all providers", () => {
  const msgs = [{ role: "user", content: "Blink LED" }];

  // Groq gpt-oss-120b: off -> low effort + include_reasoning=false
  const groqGptOssOff = formatDirectProviderPayload(
    "groq",
    "https://api.groq.com/openai/v1",
    "openai/gpt-oss-120b",
    msgs,
    0.3,
    1024,
    { thinkingMode: "off" }
  );
  assert.equal(groqGptOssOff.body.reasoning_effort, "low");
  assert.equal(groqGptOssOff.body.include_reasoning, false);

  // Groq qwen3.8: off -> none
  const groqQwenOff = formatDirectProviderPayload(
    "groq",
    "https://api.groq.com/openai/v1",
    "qwen/qwen3.8-27b",
    msgs,
    0.3,
    1024,
    { thinkingMode: "off" }
  );
  assert.equal(groqQwenOff.body.reasoning_effort, "none");

  // OpenRouter: nested reasoning object
  const openrouterOff = formatDirectProviderPayload(
    "openrouter",
    "https://openrouter.ai/api/v1",
    "anthropic/claude-sonnet-4",
    msgs,
    0.3,
    1024,
    { thinkingMode: "off" }
  );
  assert.deepEqual(openrouterOff.body.reasoning, { enabled: false, exclude: true });
  assert.equal(openrouterOff.body.reasoning_effort, undefined);

  // Ollama OpenAI-compat /v1: reasoning_effort="none"
  const ollamaV1Off = formatDirectProviderPayload(
    "ollama",
    "http://localhost:11434/v1",
    "qwen3:8b",
    msgs,
    0.3,
    1024,
    { thinkingMode: "off" }
  );
  assert.equal(ollamaV1Off.body.reasoning_effort, "none");
  assert.equal(ollamaV1Off.body.think, undefined);

  // Gemini: 2.5-flash -> none, 3-flash -> minimal, 3.8-flash -> low
  assert.equal(
    formatDirectProviderPayload(
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "gemini-2.5-flash",
      msgs,
      0.3,
      1024,
      { thinkingMode: "off" }
    ).body.reasoning_effort,
    "none"
  );
  assert.equal(
    formatDirectProviderPayload(
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "gemini-3-flash-preview",
      msgs,
      0.3,
      1024,
      { thinkingMode: "off" }
    ).body.reasoning_effort,
    "minimal"
  );
  assert.equal(
    formatDirectProviderPayload(
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "gemini-3.8-flash",
      msgs,
      0.3,
      1024,
      { thinkingMode: "off" }
    ).body.reasoning_effort,
    "low"
  );

  // Anthropic: off omits thinking, medium enables budget_tokens + temperature=1
  const claudeOff = formatDirectProviderPayload(
    "claude",
    "https://api.anthropic.com/v1",
    "claude-3-7-sonnet-latest",
    msgs,
    0.3,
    4096,
    { thinkingMode: "off" }
  );
  assert.equal(claudeOff.body.thinking, undefined);
  const claudeMed = formatDirectProviderPayload(
    "claude",
    "https://api.anthropic.com/v1",
    "claude-3-7-sonnet-latest",
    msgs,
    0.3,
    4096,
    { thinkingMode: "medium" }
  );
  assert.deepEqual(claudeMed.body.thinking, { type: "enabled", budget_tokens: 3840 });
  assert.equal(claudeMed.body.temperature, 1);

  // NVIDIA NIM hybrid model
  const nimOff = formatDirectProviderPayload(
    "nvidia",
    "https://integrate.api.nvidia.com/v1",
    "qwen/qwen3.8-27b",
    msgs,
    0.3,
    1024,
    { thinkingMode: "off" }
  );
  assert.deepEqual(nimOff.body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(nimOff.body.reasoning_effort, "none");
});
