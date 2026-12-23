import assert from "node:assert/strict";
import test from "node:test";
import { analyzeBoardMismatch } from "./boardDiagnostics.ts";

test("analyzeBoardMismatch detects ESP32 sketch compiled against Arduino UNO", () => {
  const sketch = `
    #include <Arduino.h>
    #include <WiFi.h>
    #include <esp_bt.h>
    #include <esp_sleep.h>
    void setup() {}
  `;
  const diag = analyzeBoardMismatch(sketch, { name: "Arduino UNO", fqbn: "arduino:avr:uno" });
  assert.ok(diag);
  assert.equal(diag.detectedFamily, "esp32");
  assert.equal(diag.suggestedFqbn, "esp32:esp32:esp32");
  assert.ok(diag.evidence.includes("WiFi.h"));
  assert.ok(diag.evidence.includes("esp_bt.h"));
});

test("analyzeBoardMismatch ignores ESP32 sketch when ESP32 board is selected and ignores comments", () => {
  const sketch = `
    // #include <esp_bt.h>
    #include <Arduino.h>
    #include <WiFi.h>
    #include <esp_sleep.h>
  `;
  assert.equal(
    analyzeBoardMismatch(sketch, { name: "ESP32 Dev Module", fqbn: "esp32:esp32:esp32" }),
    null
  );

  const unoCommented = `
    // #include <esp_bt.h>
    #include <Arduino.h>
  `;
  assert.equal(
    analyzeBoardMismatch(unoCommented, { name: "Arduino UNO", fqbn: "arduino:avr:uno" }),
    null
  );
});

test("analyzeBoardMismatch detects ESP32-CAM variant from header, macros, and user intent even on ESP32 Dev Module", () => {
  const camSketch = `
    #include "esp_camera.h"
    #include <WiFi.h>
    #define VSYNC_GPIO_NUM 25
    #define PCLK_GPIO_NUM 22
    void setup() {}
  `;
  const onUno = analyzeBoardMismatch(camSketch, { name: "Arduino UNO", fqbn: "arduino:avr:uno" });
  assert.equal(onUno?.suggestedFqbn, "esp32:esp32:esp32cam");

  const onDevModule = analyzeBoardMismatch(camSketch, {
    name: "ESP32 Dev Module",
    fqbn: "esp32:esp32:esp32",
  });
  assert.equal(onDevModule?.suggestedFqbn, "esp32:esp32:esp32cam");

  const byIntent = analyzeBoardMismatch(
    "void setup() {}",
    { name: "Arduino UNO", fqbn: "arduino:avr:uno" },
    "give me a simple esp32cam code"
  );
  assert.equal(byIntent?.suggestedFqbn, "esp32:esp32:esp32cam");

  assert.equal(
    analyzeBoardMismatch(camSketch, { name: "AI Thinker ESP32-CAM", fqbn: "esp32:esp32:esp32cam" }),
    null
  );
});
