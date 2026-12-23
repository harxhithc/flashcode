import assert from "node:assert/strict";
import test from "node:test";
import { applySelectedHunks, computeLineHunks } from "../components/diffHunkHelper.ts";

test("computeLineHunks detects independent changed blocks and applies per-hunk decisions", () => {
  const original = [
    "#define LED_PIN 13",
    "void setup() {",
    "  pinMode(LED_PIN, OUTPUT);",
    "}",
    "void loop() {",
    "  delay(1000);",
    "}",
  ].join("\n");

  const proposed = [
    "#define LED_PIN 2",
    "void setup() {",
    "  pinMode(LED_PIN, OUTPUT);",
    "  Serial.begin(115200);",
    "}",
    "void loop() {",
    "  delay(250);",
    "}",
  ].join("\n");

  const hunks = computeLineHunks(original, proposed);
  assert.equal(hunks.length, 3);

  // Accept hunk 0 and hunk 2, reject hunk 1
  const selective = applySelectedHunks(original, hunks, {
    0: "accepted",
    1: "rejected",
    2: "accepted",
  });
  assert.equal(
    selective,
    [
      "#define LED_PIN 2",
      "void setup() {",
      "  pinMode(LED_PIN, OUTPUT);",
      "}",
      "void loop() {",
      "  delay(250);",
      "}",
    ].join("\n")
  );

  // Accept all matches proposed
  const allAccepted = applySelectedHunks(original, hunks, {
    0: "accepted",
    1: "accepted",
    2: "accepted",
  });
  assert.equal(allAccepted, proposed);
});
