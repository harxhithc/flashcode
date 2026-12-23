import assert from "node:assert/strict";
import test from "node:test";
import {
  canFailoverBetween,
  getProviderLocality,
  isLocalAiEndpoint,
  isQuotaExhaustedError,
  isRequestTooLargeError,
  isRetryableAiError,
  parseRetryAfterHeaderMs,
  pickFailoverCandidates,
} from "./aiRetryHelper.ts";

test("isQuotaExhaustedError detects 429 and RPM quota errors accurately", () => {
  assert.equal(isQuotaExhaustedError("HTTP 429: Rate limit reached for requests per min"), true);
  assert.equal(isQuotaExhaustedError("RESOURCE_EXHAUSTED: quota exceeded"), true);
  assert.equal(isQuotaExhaustedError("HTTP 401: Invalid API key"), false);
});

test("isRetryableAiError distinguishes transient timeouts and 5xx from permanent 4xx", () => {
  assert.equal(isRetryableAiError("Request timed out waiting for AI provider"), true);
  assert.equal(
    isRetryableAiError(
      "Timed out waiting for local AI server waiting for first response token (prompt processing) (300s)."
    ),
    true
  );
  assert.equal(isRetryableAiError("Failed reading AI stream: unexpected EOF"), true);
  assert.equal(isRetryableAiError("", 503), true);
  assert.equal(isRetryableAiError("", 429), true);
  assert.equal(isRetryableAiError("HTTP 500 Internal Server Error"), true);
  assert.equal(isRetryableAiError("HTTP 529: Overloaded"), true);
  assert.equal(isRetryableAiError("AI request failed: connection reset by peer"), true);
  assert.equal(isRetryableAiError("HTTP 400: bad request", 400), false);
});

test("detects HTTP 413 and Groq TPM overflow as retryable/quota errors", () => {
  const tpmError =
    "HTTP 413: Request too large for model openai/gpt-oss-120b in organization org_123 on tokens per minute (TPM): Limit 8000, Requested 8246";
  assert.equal(isRetryableAiError(tpmError), true);
  assert.equal(isRetryableAiError(tpmError, 413), true);
  assert.equal(isQuotaExhaustedError(tpmError), true);
  assert.equal(isRequestTooLargeError(tpmError), true);
  assert.equal(isRequestTooLargeError("HTTP 413"), true);
  assert.equal(isRequestTooLargeError("HTTP 400: bad request"), false);
});

test("parseRetryAfterHeaderMs clamps seconds cleanly between 500ms and 12s", () => {
  assert.equal(parseRetryAfterHeaderMs("3"), 3000);
  assert.equal(parseRetryAfterHeaderMs("0.1"), 500);
  assert.equal(parseRetryAfterHeaderMs("60"), 12000);
  assert.equal(parseRetryAfterHeaderMs(null), null);
});

test("pickFailoverCandidates enforces strict cloud vs local isolation", () => {
  const providers = {
    groq: {
      id: "groq",
      name: "Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      enabled: true,
      requiresKey: true,
    },
    gemini: {
      id: "gemini",
      name: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      enabled: true,
      requiresKey: true,
    },
    openai: {
      id: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      enabled: true,
      requiresKey: true,
    },
    ollama: {
      id: "ollama",
      name: "Ollama",
      baseUrl: "http://localhost:11434/v1",
      enabled: true,
      requiresKey: false,
    },
    lmstudio: {
      id: "lmstudio",
      name: "LM Studio",
      baseUrl: "http://127.0.0.1:1234/v1",
      enabled: true,
      requiresKey: false,
    },
  };

  // Cloud primary only selects keyed cloud backups, never Ollama or LM Studio
  const cloudBackups = pickFailoverCandidates(providers, "groq", {
    groq: true,
    gemini: true,
    openai: false,
  });
  assert.deepEqual(
    cloudBackups.map((b) => b.id),
    ["gemini"]
  );

  // Local primary only selects other local runtimes, never cloud APIs
  const localBackups = pickFailoverCandidates(providers, "ollama", {
    groq: true,
    gemini: true,
    openai: true,
  });
  assert.deepEqual(
    localBackups.map((b) => b.id),
    ["lmstudio"]
  );
});

test("locality classification distinguishes cloud endpoints from local and LAN runtimes", () => {
  assert.equal(getProviderLocality("groq", "https://api.groq.com/openai/v1"), "cloud");
  assert.equal(getProviderLocality("custom-cloud", "https://api.together.xyz/v1"), "cloud");
  assert.equal(getProviderLocality("ollama", ""), "local");
  assert.equal(getProviderLocality("lmstudio", "http://127.0.0.1:1234/v1"), "local");
  assert.equal(isLocalAiEndpoint("custom-lan", "http://192.168.1.50:8080/v1"), true);
  assert.equal(isLocalAiEndpoint("custom-mdns", "http://macbook.local:11434/v1"), true);
  assert.equal(isLocalAiEndpoint("custom-noscheme", "localhost:1234/v1"), true);
  assert.equal(
    canFailoverBetween(
      { id: "groq", baseUrl: "https://api.groq.com/openai/v1" },
      { id: "lmstudio", baseUrl: "http://127.0.0.1:1234/v1" }
    ),
    false
  );
  assert.equal(
    canFailoverBetween(
      { id: "groq", baseUrl: "https://api.groq.com/openai/v1" },
      { id: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" }
    ),
    true
  );
});
