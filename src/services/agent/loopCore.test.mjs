// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { getModelCapabilityProfile } from "../providerAdapters/capabilities.ts";
import { validateChatPayloadBeforeSend } from "../providerAdapters/validation.ts";
import { createToolResult, runLoopWithDefaults } from "./testUtils.mjs";

test("capability contextWindow tunes model compaction budget and small-model prompt", async () => {
  const longHistory = Array.from({ length: 30 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `history ${index} ${"x".repeat(2000)}`,
  }));

  const run = async (capability) => {
    const captured = [];
    const result = await runLoopWithDefaults(
      {
        userGoal: "Fix the sketch",
        sketchDir: "/tmp/capability_budget",
        maxSteps: 2,
        capability,
        historyMessages: longHistory,
      },
      {
        callModel: async (messages) => {
          captured.push(messages);
          return { ok: true, reply: "done" };
        },
        runTool: async (toolName) => createToolResult(toolName),
      }
    );
    assert.equal(result.status, "completed");
    return captured[0];
  };

  const small = await run({
    supportsNativeTools: true,
    contextWindow: 16_384,
    maxOutputTokens: 2048,
    smallModelMode: true,
    rateLimitProfile: "standard",
  });
  const large = await run({
    supportsNativeTools: true,
    contextWindow: 1_000_000,
    maxOutputTokens: 8192,
    smallModelMode: false,
    rateLimitProfile: "standard",
  });

  const totalChars = (messages) =>
    messages.reduce((sum, message) => sum + (message.content?.length || 0), 0);

  assert.ok(totalChars(small) < totalChars(large));
  assert.ok(small[0].content.includes("Small-model mode"));
  assert.ok(!large[0].content.includes("Small-model mode"));
});

test("runAutonomousAgentLoop budgets each free_fast Groq turn including tools and maxTokens", async () => {
  const capability = getModelCapabilityProfile(
    "groq",
    "openai/gpt-oss-120b",
    "https://api.groq.com/openai/v1"
  );
  const longHistory = Array.from({ length: 30 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `history ${index} ${"x".repeat(2000)}`,
  }));
  let captured;
  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix the sketch",
      sketchDir: "/tmp/free_fast_budget",
      maxSteps: 1,
      capability,
      historyMessages: longHistory,
    },
    {
      callModel: async (messages, _signal, _preferredProviderId, allowedTools, _model, turnOptions) => {
        captured = { messages, allowedTools, turnOptions };
        return { ok: true, reply: "done" };
      },
      runTool: async (toolName) => createToolResult(toolName),
    }
  );
  assert.equal(result.status, "completed");
  assert.ok(captured);
  const validation = validateChatPayloadBeforeSend({
    providerId: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    messages: captured.messages,
    maxTokens: captured.turnOptions.maxTokens,
    enableTools: true,
    allowedTools: captured.allowedTools,
  });
  assert.equal(validation.ok, true, validation.ok ? "" : validation.error);
});

test("runAutonomousAgentLoop completes closed-loop self-heal (edit -> fail -> fix -> pass)", async () => {
  const appliedEdits = [];
  let turn = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix LED blink sketch",
      sketchDir: "/tmp/blink_sketch",
      activeFileName: "blink.ino",
      fqbn: "arduino:avr:uno",
    },
    {
      onApplyEdit: (path, newContent, summary) => {
        appliedEdits.push({ path, newContent, summary });
      },
      callModel: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "tc1",
                name: "propose_file_edit",
                arguments: {
                  path: "blink.ino",
                  new_content: "void setup() { pinMode(LED_BUILTIN, OUTPUT }",
                  summary: "Initial blink code",
                },
              },
              {
                id: "tc2",
                name: "compile_active_sketch",
                arguments: {},
              },
            ],
          };
        }
        if (turn === 2) {
          return {
            ok: true,
            toolCalls: [
              {
                id: "tc3",
                name: "propose_file_edit",
                arguments: {
                  path: "blink.ino",
                  new_content: "void setup() { pinMode(LED_BUILTIN, OUTPUT); }\nvoid loop() {}",
                  summary: "Fix missing semicolon and brace",
                },
              },
              {
                id: "tc4",
                name: "compile_active_sketch",
                arguments: {},
              },
            ],
          };
        }
        return {
          ok: true,
          reply: "Fixed the syntax error and verified the sketch compiles cleanly.",
        };
      },
      runTool: async (toolName, args) => {
        if (toolName === "propose_file_edit") {
          return {
            toolName,
            success: true,
            elapsedMs: 12,
            output: {
              path: args.path,
              newContent: args.new_content,
              originalContent: "",
              summary: args.summary,
              applied: Boolean(args.auto_apply),
            },
          };
        }
        if (toolName === "compile_active_sketch") {
          const isFixed = turn >= 2;
          return {
            toolName,
            success: true,
            elapsedMs: 140,
            output: {
              success: isFixed,
              stdout_tail: isFixed ? "Sketch uses 924 bytes" : "",
              stderr: isFixed ? "" : "blink.ino:1:42: error: expected ';' before '}' token",
            },
          };
        }
        return { toolName, success: false, output: {}, error: "Unexpected tool", elapsedMs: 1 };
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(appliedEdits.length, 2);
  assert.equal(result.steps.length, 4);
  assert.equal(result.steps[1].status, "failed");
  assert.equal(result.steps[3].status, "success");
  assert.match(result.steps[3].title, /Passed/);
  assert.match(result.finalReply, /\*\*Outcome\*\*/);
  assert.ok(result.finalReply.includes("**What was fixed:** Updated blink.ino"));
  assert.ok(result.finalReply.includes("**Compile result:** Passed"));
  assert.ok(result.finalReply.includes("**Files changed:** blink.ino"));
  assert.ok(result.finalReply.includes("**Next action:** Done — compile passed."));
});

test("provider failure ends with the exact blocker and a next action", async () => {
  const result = await runLoopWithDefaults(
    {
      userGoal: "Fix the sketch",
      sketchDir: "/tmp/failure_summary",
    },
    {
      callModel: async () => ({
        ok: false,
        error: "HTTP 401 Unauthorized: invalid API key",
      }),
      runTool: async (toolName) => createToolResult(toolName),
    }
  );

  assert.equal(result.status, "error");
  assert.ok(result.finalReply.includes("**Blocker:** HTTP 401 Unauthorized: invalid API key"));
  assert.ok(result.finalReply.includes("**Next recommended action:**"));
  assert.ok(result.error?.includes("HTTP 401"));
});

test("Continue forwards the previous run's provider and model to the model caller", async () => {
  let captured;
  const result = await runLoopWithDefaults(
    {
      userGoal: "Continue from where you left off and finish the fix.",
      sketchDir: "/tmp/continue_provider",
      preferredProviderId: "openai",
      preferredModel: "gpt-4o-mini",
    },
    {
      callModel: async (_messages, _signal, preferredProviderId, _allowedTools, preferredModel) => {
        captured = { preferredProviderId, preferredModel };
        return {
          ok: true,
          reply: "Finished.",
          providerId: "openai",
          providerName: "OpenAI",
          model: "gpt-4o-mini",
        };
      },
      runTool: async (toolName) => createToolResult(toolName),
    }
  );

  assert.equal(result.status, "completed");
  assert.deepEqual(captured, {
    preferredProviderId: "openai",
    preferredModel: "gpt-4o-mini",
  });
  assert.equal(result.providerId, "openai");
  assert.equal(result.model, "gpt-4o-mini");
});

test("runAutonomousAgentLoop terminates cleanly at maxSteps without looping indefinitely", async () => {
  let calls = 0;

  const result = await runLoopWithDefaults(
    {
      userGoal: "Keep looking for distinct files",
      maxSteps: 3,
    },
    {
      callModel: async () => {
        calls++;
        return {
          ok: true,
          toolCalls: [
            { id: `c${calls}`, name: "find_files", arguments: { pattern: `file${calls}.h` } },
          ],
        };
      },
      runTool: async (toolName) => createToolResult(toolName, { files: [], count: 0 }, { elapsedMs: 5 }),
    }
  );

  assert.equal(calls, 3);
  assert.equal(result.status, "max_steps_reached");
  assert.equal(result.steps.length, 3);
});

test("runAutonomousAgentLoop aborts immediately when AbortController fires", async () => {
  const controller = new AbortController();

  const result = await runLoopWithDefaults(
    {
      userGoal: "Run task",
      signal: controller.signal,
    },
    {
      callModel: async () => {
        controller.abort();
        return {
          ok: true,
          toolCalls: [{ id: "c1", name: "list_workspace_files", arguments: {} }],
        };
      },
      runTool: async () => {
        throw new Error("runTool should not execute after abort");
      },
    }
  );

  assert.equal(result.status, "aborted");
  assert.equal(result.steps.length, 0);
});
