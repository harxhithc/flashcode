import assert from "node:assert/strict";
import test from "node:test";
import {
  createStreamingThinkParser,
  formatProviderErrorMessage,
  parseAgentResponse,
  stripFlashActionXml,
  stripThinkTags,
} from "../components/ai/agentResponseParser.ts";

test("stripThinkTags removes closed and truncated reasoning blocks", () => {
  assert.equal(stripThinkTags("<think>internal notes</think>\nFinal answer"), "Final answer");
  assert.equal(stripThinkTags("Before<think>cut off mid thought"), "Before");
});

test("parseAgentResponse extracts flash_action edit_code and preserves concise prose", () => {
  const reply = [
    "Updated PWM pin and added debounce.",
    '<flash_action type="edit_code">',
    "```cpp",
    "void setup() { pinMode(9, OUTPUT); }",
    "void loop() {}",
    "```",
    "</flash_action>",
    '<flash_action type="compile" />',
  ].join("\n");

  const parsed = parseAgentResponse(reply, "update pwm");
  assert.equal(parsed.proposedCode, "void setup() { pinMode(9, OUTPUT); }\nvoid loop() {}");
  assert.equal(parsed.summaryText, "Updated PWM pin and added debounce.");
  assert.equal(parsed.hasCompile, true);
  assert.equal(parsed.hasFlash, false);
});

test("parseAgentResponse recovers code from truncated unclosed fence without dumping to chat", () => {
  const reply = [
    "Here is the Arduino Nano sketch.",
    "```cpp",
    "#include <Servo.h>",
    "void setup() { Serial.begin(9600); }",
    "void loop() {}",
  ].join("\n");

  const parsed = parseAgentResponse(reply, "give me the code for arduino nano");
  assert.ok(parsed.proposedCode?.includes("#include <Servo.h>"));
  assert.equal(parsed.summaryText, "Here is the Arduino Nano sketch.");
});

test("formatProviderErrorMessage converts raw HTTP JSON errors into clean notices", () => {
  const raw =
    'Connection to Google Gemini failed: HTTP 503: [{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}]';
  const parsed = formatProviderErrorMessage(raw);
  assert.equal(parsed.isError, true);
  assert.equal(parsed.isQuota, false);
  assert.equal(parsed.title, "Provider Error (HTTP 503)");
  assert.equal(parsed.detail, "This model is currently experiencing high demand.");

  const groq429 = formatProviderErrorMessage("Connection to Groq failed: HTTP 429: ");
  assert.equal(groq429.isError, true);
  assert.equal(groq429.isQuota, true);
  assert.ok(!groq429.detail.endsWith(":"));
});

test("stripFlashActionXml removes attribute-bearing and self-closing flash_action tags", () => {
  const raw = [
    '<flash_action type="read_file" path="radio_manager.cpp" />',
    '<flash_action type="read_file" path="radio_manager.h" />',
    "Here is the explanation.",
  ].join("\n");
  assert.equal(stripFlashActionXml(raw), "Here is the explanation.");
  const parsed = parseAgentResponse(raw, "explain");
  assert.equal(parsed.summaryText, "Here is the explanation.");
});

test("formatProviderErrorMessage parses bare HTTP 400 tool_use_failed JSON cleanly", () => {
  const raw =
    'HTTP 400: {"error":{"message":"tool call validation failed: parameters for tool read_file did not match schema: errors: [missing properties: \'path\']","type":"invalid_request_error","code":"tool_use_failed"}}';
  const parsed = formatProviderErrorMessage(raw);
  assert.equal(parsed.isError, true);
  assert.equal(parsed.title, "Provider Error (HTTP 400)");
  assert.ok(parsed.detail.includes("tool call validation failed"));
});

test("parseAgentResponse extracts multiple flash_action edit_code files and named fenced blocks", () => {
  const xmlMulti = [
    "Split blink helpers into utils.h and utils.cpp.",
    '<flash_action type="edit_code" path="utils.h">',
    "#pragma once",
    "void initBlink();",
    "</flash_action>",
    '<flash_action type="edit_code" path="utils.cpp">',
    '#include "utils.h"',
    "void initBlink() {}",
    "</flash_action>",
    '<flash_action type="edit_code" path="sketch.ino">',
    '#include "utils.h"',
    "void setup() { initBlink(); }",
    "void loop() {}",
    "</flash_action>",
    '<flash_action type="compile" />',
  ].join("\n");

  const parsedXml = parseAgentResponse(xmlMulti, "split into 2 files");
  assert.equal(parsedXml.proposedFiles.length, 3);
  assert.deepEqual(
    parsedXml.proposedFiles.map((f) => f.path),
    ["utils.h", "utils.cpp", "sketch.ino"]
  );
  assert.ok(parsedXml.proposedCode?.includes("initBlink();"));
  assert.equal(parsedXml.summaryText, "Split blink helpers into utils.h and utils.cpp.");
  assert.equal(parsedXml.hasCompile, true);

  const switchParsed = parseAgentResponse(
    '<flash_action type="switch_board" fqbn="esp32:esp32:esp32cam" />\nSwitched to ESP32-CAM.',
    "give me esp32cam code"
  );
  assert.equal(switchParsed.targetBoardFqbn, "esp32:esp32:esp32cam");
  assert.equal(switchParsed.summaryText, "Switched to ESP32-CAM.");

  const fencedMulti = [
    "Created separate header and source files.",
    "**utils.h**",
    "```cpp",
    "#pragma once",
    "void blinkLED();",
    "```",
    "**sketch.ino**",
    "```cpp",
    '#include "utils.h"',
    "void setup() {}",
    "void loop() { blinkLED(); }",
    "```",
  ].join("\n");

  const parsedFenced = parseAgentResponse(fencedMulti, "separate files");
  assert.equal(parsedFenced.proposedFiles.length, 2);
  assert.deepEqual(
    parsedFenced.proposedFiles.map((f) => f.path),
    ["utils.h", "sketch.ino"]
  );
  assert.equal(parsedFenced.summaryText, "Created separate header and source files.");
});

test("createStreamingThinkParser separates <think> blocks in single and multi-chunk streams", () => {
  const p1 = createStreamingThinkParser();
  const r1 = p1.push("<think>step 1\nstep 2</think>\nFinal answer");
  const f1 = p1.flush();
  assert.equal(r1.reasoningDelta + f1.reasoningDelta, "step 1\nstep 2");
  assert.equal(r1.visibleDelta + f1.visibleDelta, "\nFinal answer");

  const p2 = createStreamingThinkParser();
  const chunks = ["Hello ", "<thi", "nk>inter", "nal ", "notes</thi", "nk> world"];
  let vis = "";
  let reas = "";
  for (const c of chunks) {
    const out = p2.push(c);
    vis += out.visibleDelta;
    reas += out.reasoningDelta;
  }
  const tail = p2.flush();
  vis += tail.visibleDelta;
  reas += tail.reasoningDelta;
  assert.equal(vis, "Hello  world");
  assert.equal(reas, "internal notes");
});

test("createStreamingThinkParser handles 1-char streaming, case-insensitivity, and multiple blocks", () => {
  const input = "A<THINK>one</tHiNk>B<think>two</think>C";
  const parser = createStreamingThinkParser();
  let vis = "";
  let reas = "";
  for (const ch of input) {
    const out = parser.push(ch);
    vis += out.visibleDelta;
    reas += out.reasoningDelta;
    // Empty pushes mid-tag must be no-ops
    const empty = parser.push("");
    assert.equal(empty.visibleDelta, "");
    assert.equal(empty.reasoningDelta, "");
  }
  const tail = parser.flush();
  assert.equal(vis + tail.visibleDelta, "ABC");
  assert.equal(reas + tail.reasoningDelta, "onetwo");
});

test("createStreamingThinkParser preserves non-tag '<' characters and flushes incomplete blocks", () => {
  const mathParser = createStreamingThinkParser();
  const m1 = mathParser.push("if (a <");
  assert.equal(m1.visibleDelta, "if (a ");
  assert.equal(m1.reasoningDelta, "");
  const m2 = mathParser.push(" b && c < 5)");
  assert.equal(m2.visibleDelta, "< b && c < 5)");
  assert.equal(m2.reasoningDelta, "");
  assert.deepEqual(mathParser.flush(), { visibleDelta: "", reasoningDelta: "" });

  const trailingLt = createStreamingThinkParser();
  const t1 = trailingLt.push("x <");
  assert.equal(t1.visibleDelta, "x ");
  const t2 = trailingLt.flush();
  assert.equal(t2.visibleDelta, "<");
  assert.equal(t2.reasoningDelta, "");

  const unclosedThink = createStreamingThinkParser();
  const u1 = unclosedThink.push("Visible<think>partial thought</thi");
  assert.equal(u1.visibleDelta, "Visible");
  assert.equal(u1.reasoningDelta, "partial thought");
  const u2 = unclosedThink.flush();
  assert.equal(u2.visibleDelta, "");
  assert.equal(u2.reasoningDelta, "</thi");
});
