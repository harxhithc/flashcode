import test from "node:test";
import assert from "node:assert/strict";
import { getBoardPinoutForFqbn } from "./boardPinouts.ts";
import { emptyPinScanReport, scanSketchCodeFallback } from "./pinScanner.ts";

test("getBoardPinoutForFqbn resolves board profiles", () => {
  const esp = getBoardPinoutForFqbn("esp32:esp32:esp32");
  assert.equal(esp.family, "esp32");
  assert.equal(esp.voltage, "3.3V");
  assert.ok(esp.pins.some((p) => p.pin === 34 && p.capabilities.includes("INPUT_ONLY")));

  const uno = getBoardPinoutForFqbn("arduino:avr:uno");
  assert.equal(uno.family, "uno");
  assert.equal(uno.voltage, "5V");
});

test("scanSketchCodeFallback resolves #define and detects ESP32 input-only & flash conflicts", () => {
  const report = scanSketchCodeFallback(
    [
      {
        name: "sketch.ino",
        content: [
          "#define STATUS_LED 34",
          "const int FLASH_PIN = 6;",
          "void setup() {",
          "  pinMode(STATUS_LED, OUTPUT);",
          "  digitalWrite(FLASH_PIN, HIGH);",
          "}",
        ].join("\n"),
      },
    ],
    "esp32:esp32:esp32"
  );

  assert.equal(report.boardFamily, "esp32");
  assert.equal(report.usages.length, 2);
  assert.equal(report.conflictCount, 2);
  assert.ok(report.diagnostics.some((d) => d.pin === 34 && d.title === "Input-Only Pin"));
  assert.ok(report.diagnostics.some((d) => d.pin === 6 && d.title === "Internal SPI Flash Pin"));
});

test("scanSketchCodeFallback detects mixed peripheral conflicts", () => {
  const report = scanSketchCodeFallback(
    [
      {
        name: "main.ino",
        content: [
          "void setup() {",
          "  Wire.begin(21, 22);",
          "  digitalWrite(21, HIGH);",
          "}",
        ].join("\n"),
      },
    ],
    "esp32:esp32:esp32"
  );

  assert.ok(report.diagnostics.some((d) => d.pin === 21 && d.title === "Pin Peripheral Conflict"));
});

test("scanSketchCodeFallback treats GPIO input mode and analogRead on the same pin as compatible", () => {
  const report = scanSketchCodeFallback(
    [
      {
        name: "main.ino",
        content: [
          "void setup() {",
          "  pinMode(A0, INPUT);",
          "  pinMode(A1, INPUT_PULLUP);",
          "}",
          "void loop() {",
          "  int raw = analogRead(A0);",
          "  int raw2 = analogRead(A1);",
          "  int d = digitalRead(A0);",
          "}",
        ].join("\n"),
      },
    ],
    "arduino:avr:uno"
  );
  assert.equal(report.conflictCount, 0);
  assert.ok(report.usages.some((u) => u.pin === 14 && u.operation === "analogRead"));
});

test("scanSketchCodeFallback still flags pinMode OUTPUT combined with analogRead", () => {
  const report = scanSketchCodeFallback(
    [
      {
        name: "main.ino",
        content: [
          "void setup() {",
          "  pinMode(A0, OUTPUT);",
          "}",
          "void loop() {",
          "  int raw = analogRead(A0);",
          "}",
        ].join("\n"),
      },
    ],
    "arduino:avr:uno"
  );
  assert.ok(report.diagnostics.some((d) => d.pin === 14 && d.title === "Pin Peripheral Conflict"));
});

test("emptyPinScanReport and empty file lists produce zero usages and zero issues", () => {
  const empty = emptyPinScanReport("esp32:esp32:esp32");
  assert.equal(empty.usages.length, 0);
  assert.equal(empty.diagnostics.length, 0);
  assert.equal(empty.conflictCount, 0);
  assert.equal(empty.warningCount, 0);

  const fromNoFiles = scanSketchCodeFallback([], "esp32:esp32:esp32");
  assert.equal(fromNoFiles.usages.length, 0);
  assert.equal(fromNoFiles.diagnostics.length, 0);
  assert.equal(fromNoFiles.conflictCount, 0);
  assert.equal(fromNoFiles.warningCount, 0);
});

test("scanSketchCodeFallback resolves constants across unsaved multi-file buffers", () => {
  const report = scanSketchCodeFallback(
    [
      {
        name: "pins.h",
        content: "#define LED_PIN 2\n",
      },
      {
        name: "sketch.ino",
        content: "void setup() {\n  pinMode(LED_PIN, OUTPUT);\n}\n",
      },
    ],
    "esp32:esp32:esp32"
  );
  assert.equal(report.usages.length, 1);
  assert.equal(report.usages[0]?.pin, 2);
  assert.equal(report.warningCount, 1);
});
