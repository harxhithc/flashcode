import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_GOVERNANCE_POLICY,
  isEndpointAllowedByPolicy,
  extractPolicyHost,
} from "./policyHelpers.ts";

test("isEndpointAllowedByPolicy permits all URLs when airGappedMode is disabled", () => {
  assert.equal(
    isEndpointAllowedByPolicy("https://api.groq.com/openai/v1", DEFAULT_GOVERNANCE_POLICY),
    true
  );
});

test("isEndpointAllowedByPolicy blocks external clouds and allows loopback + allowlist when enabled", () => {
  const strictPolicy = {
    airGappedMode: true,
    disableAutoUpdate: true,
    lockedByAdmin: true,
    allowedAiBaseUrls: ["https://internal-llm.corp.local/v1"],
    policySource: "system",
  };

  assert.equal(extractPolicyHost("http://localhost:11434/v1"), "localhost");
  assert.equal(isEndpointAllowedByPolicy("http://localhost:11434/v1", strictPolicy), true);
  assert.equal(isEndpointAllowedByPolicy("http://127.0.0.1:11434/api/generate", strictPolicy), true);
  assert.equal(isEndpointAllowedByPolicy("http://[::1]:11434/v1", strictPolicy), true);
  assert.equal(
    isEndpointAllowedByPolicy("https://internal-llm.corp.local/v1/chat/completions", strictPolicy),
    true
  );

  assert.equal(isEndpointAllowedByPolicy("https://api.groq.com/openai/v1", strictPolicy), false);
  assert.equal(isEndpointAllowedByPolicy("https://api.openai.com/v1", strictPolicy), false);
  assert.equal(
    isEndpointAllowedByPolicy("https://generativelanguage.googleapis.com/v1beta", strictPolicy),
    false
  );
});
