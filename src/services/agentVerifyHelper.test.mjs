import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_AUTO_HEAL_ATTEMPTS,
  buildAutoHealPrompt,
  buildPreflightRepairPayload,
  decideMissingCoreAction,
  enrichUserGoalWithPreflightRepair,
  extractCompilerErrorSnippet,
  findCrossArchMissingHeader,
  formatCompactCompilerErrorSummary,
  isEnvironmentCompileFailure,
  looksLikeCompilerDiagnostics,
  resolveEffectiveUserGoal,
} from "../components/ai/agentVerifyHelper.ts";

test("isEnvironmentCompileFailure distinguishes toolchain/environment issues from C++ errors", () => {
  assert.equal(isEnvironmentCompileFailure("No target board selected."), true);
  assert.equal(isEnvironmentCompileFailure("Compilation already running."), true);
  assert.equal(
    isEnvironmentCompileFailure("sketch.ino:14:3: error: 'doserServo' was not declared in this scope"),
    false
  );
});

test("extractCompilerErrorSnippet prioritizes actual error lines over verbose compiler noise", () => {
  const verbose = [
    "Using board 'uno' from platform in folder: /home/user/.arduino15",
    "Compiling sketch...",
    "In function 'void loop()':",
    "sketch.ino:22:5: error: expected ';' before 'digitalWrite'",
    "   digitalWrite(13, HIGH);",
    "Multiple libraries were found for 'Servo.h'",
  ].join("\n");

  const snippet = extractCompilerErrorSnippet(verbose);
  assert.ok(snippet.includes("error: expected ';' before 'digitalWrite'"));
  assert.ok(!snippet.includes("Multiple libraries"));
});

test("buildAutoHealPrompt includes attempt counter, goal, and edit_code contract", () => {
  const prompt = buildAutoHealPrompt(
    "blink pin 13",
    "sketch.ino:3:1: error: expected ';' before '}'",
    1,
    MAX_AUTO_HEAL_ATTEMPTS
  );
  assert.ok(prompt.includes("auto-repair pass 1/3"));
  assert.ok(prompt.includes("blink pin 13"));
  assert.ok(prompt.includes('<flash_action type="edit_code">'));
});

test("looksLikeCompilerDiagnostics identifies pasted compiler errors without double-triggering on preflight blocks", () => {
  assert.equal(
    looksLikeCompilerDiagnostics(
      "/home/user/.cache/flashcode/staging/main/radio_manager.cpp:47:21: error: no matching function for call to 'SX1278::begin'"
    ),
    true
  );
  assert.equal(
    looksLikeCompilerDiagnostics("undefined reference to `setupRadio()'"),
    true
  );
  assert.equal(
    looksLikeCompilerDiagnostics("Please blink the built-in LED at 1 Hz."),
    false
  );
  assert.equal(
    looksLikeCompilerDiagnostics(
      "Fix this compiler error.\n\n## 1. Exact Diagnostics\n1. [Error] radio_manager.cpp:47: no matching function"
    ),
    false
  );
});

test("enrichUserGoalWithPreflightRepair automatically invokes buildRepairContext for pasted compiler logs", async () => {
  const calls = [];
  const rawGoal =
    "Can you fix this?\nradio_manager.cpp:47:21: error: no matching function for call to 'SX1278::begin(double)'";
  const enriched = await enrichUserGoalWithPreflightRepair({
    userText: rawGoal,
    sketchDir: "/tmp/lora_spotter",
    fqbn: "esp32:esp32:esp32",
    smallModelMode: false,
    buildRepairContextFn: async (sketchDir, fqbn, rawLogs, maxTokens) => {
      calls.push({ sketchDir, fqbn, rawLogs, maxTokens });
      return {
        promptContext:
          "## 1. Exact Diagnostics\n1. [Error] radio_manager.cpp:47:21: no matching function\n\n## 3. Candidate / Authoritative API Signatures\nint16_t begin(const ConfigLoRa_t& cfg);",
        report: {
          success: false,
          rawErrorCount: 1,
          rawWarningCount: 0,
          diagnostics: [
            {
              severity: "error",
              file: "radio_manager.cpp",
              line: 47,
              message: "no matching function",
            },
          ],
          summary: "1 error",
        },
      };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].sketchDir, "/tmp/lora_spotter");
  assert.equal(calls[0].fqbn, "esp32:esp32:esp32");
  assert.equal(calls[0].maxTokens, 1800);
  assert.ok(enriched.startsWith(rawGoal));
  assert.ok(enriched.includes("## 1. Exact Diagnostics"));
  assert.ok(enriched.includes("ConfigLoRa_t"));

  // Normal conversational prompt skips buildRepairContext
  const untouched = await enrichUserGoalWithPreflightRepair({
    userText: "Add a status LED on GPIO 2",
    sketchDir: "/tmp/lora_spotter",
    buildRepairContextFn: async () => {
      throw new Error("should not be called for non-diagnostic prompts");
    },
  });
  assert.equal(untouched, "Add a status LED on GPIO 2");
});

test("buildPreflightRepairPayload keeps visible summary minimal and scales budget by capability", async () => {
  const seenBudgets = [];
  const rawLogs = [
    "/home/user/Arduino/libraries/Servo/src/esp32/ServoTimers.h:3:33: error: 'SOC_LEDC_TIMER_BIT_WIDE_NUM' was not declared",
    "/home/user/.cache/flashcode/staging/main/main.ino:59:10: error: 'class EEPROMClass' has no member named 'update'",
  ].join("\n");

  const makePayload = (capability) =>
    buildPreflightRepairPayload({
      rawLogs,
      boardLabel: "AI Thinker ESP32-CAM (esp32:esp32:esp32cam)",
      sketchDir: "/tmp/compost",
      fqbn: "esp32:esp32:esp32cam",
      capability,
      buildRepairContextFn: async (_dir, _fqbn, _logs, maxTokens) => {
        seenBudgets.push(maxTokens);
        return {
          promptContext: "## 1. Exact Diagnostics\n1. [Error] main.ino:59:10: no member named 'update'",
          report: {
            success: false,
            rawErrorCount: 2,
            rawWarningCount: 0,
            diagnostics: [{ severity: "error", file: "main.ino", line: 59, message: "no member" }],
            summary: "2 errors",
          },
        };
      },
    });

  const gemini = await makePayload({ contextWindow: 1_000_000, rateLimitProfile: "free_standard" });
  await makePayload({ contextWindow: 131_072, rateLimitProfile: "free_fast" });
  await makePayload({ contextWindow: 32_768, smallModelMode: true });
  await makePayload({ contextWindow: 200_000, rateLimitProfile: "standard" });

  assert.deepEqual(seenBudgets, [4000, 1800, 1000, 3200]);
  assert.equal(
    gemini.displayText,
    "Fix compiler errors for AI Thinker ESP32-CAM (esp32:esp32:esp32cam) — 2 errors in ServoTimers.h, main.ino"
  );
  assert.ok(!gemini.displayText.includes("Preflight declarations"));
  assert.ok(gemini.backgroundContext?.includes("Preflight declarations below are authoritative"));
  assert.ok(gemini.backgroundContext?.includes("## 1. Exact Diagnostics"));
  assert.equal(
    formatCompactCompilerErrorSummary("Arduino UNO (arduino:avr:uno)", "unknown failure"),
    "Fix compiler error for Arduino UNO (arduino:avr:uno)"
  );
});

test("resolveEffectiveUserGoal inherits substantive turn on proceed and findCrossArchMissingHeader catches esp_camera.h", () => {
  assert.equal(
    resolveEffectiveUserGoal("proceed", [
      { role: "user", content: "give me a simple esp32cam code" },
      { role: "assistant", content: "Quota hit" },
    ]),
    "give me a simple esp32cam code"
  );
  assert.equal(
    resolveEffectiveUserGoal("add blinking LED", [
      { role: "user", content: "give me a simple esp32cam code" },
    ]),
    "add blinking LED"
  );
  assert.deepEqual(
    findCrossArchMissingHeader("sketch.ino:1:10: fatal error: esp_camera.h: No such file or directory", {
      name: "Arduino UNO",
      fqbn: "arduino:avr:uno",
    }),
    { header: "esp_camera.h", suggestedFqbn: "esp32:esp32:esp32cam" }
  );
  assert.equal(
    findCrossArchMissingHeader("sketch.ino:1:10: fatal error: esp_camera.h: No such file or directory", {
      name: "AI Thinker ESP32-CAM",
      fqbn: "esp32:esp32:esp32cam",
    }),
    null
  );
});

test("decideMissingCoreAction skips agent verify and respects air-gapped, active, paused, and failed downloads", () => {
  const baseStatus = {
    arduinoCliAvailable: true,
    installedCores: ["arduino:avr"],
    airGappedMode: false,
  };

  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "arduino:avr:uno",
      status: baseStatus,
      downloads: [],
    }),
    null
  );
  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: null,
      downloads: [],
    }),
    null
  );
  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: { ...baseStatus, arduinoCliAvailable: false },
      downloads: [],
    }),
    null
  );

  const airGapped = decideMissingCoreAction({
    targetFqbn: "esp32:esp32:esp32:FlashSize=4M",
    status: { ...baseStatus, airGappedMode: true },
    downloads: [],
    shouldFlash: true,
  });
  assert.equal(airGapped?.kind, "air-gapped");
  assert.equal(airGapped?.platformId, "esp32:esp32");
  assert.ok(airGapped?.noticeText.includes("Upload was also skipped."));

  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: baseStatus,
      downloads: [{ kind: "core", target: "esp32:esp32", status: "downloading" }],
    })?.kind,
    "already-active"
  );
  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: baseStatus,
      downloads: [{ kind: "core", target: "esp32:esp32", status: "queued" }],
    })?.kind,
    "already-active"
  );
  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: baseStatus,
      downloads: [{ kind: "core", target: "esp32:esp32", status: "paused" }],
    })?.kind,
    "already-paused"
  );
  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: baseStatus,
      downloads: [{ kind: "core", target: "esp32:esp32", status: "failed" }],
    })?.kind,
    "start-download"
  );
  assert.equal(
    decideMissingCoreAction({
      targetFqbn: "esp32:esp32:esp32",
      status: baseStatus,
      downloads: [],
    })?.kind,
    "start-download"
  );
});
