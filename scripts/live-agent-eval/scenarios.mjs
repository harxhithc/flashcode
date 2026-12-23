// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import fs from "node:fs";
import path from "node:path";

/** Static repair benchmark scenarios executed by the live eval runner. */
export const SCENARIOS = [
  {
    name: "radiolib-7-to-8-migration",
    description: "SX1278::begin positional args + setPacketReceivedAction -> ConfigLoRa_t + setIrqAction",
    defaultFqbn: "esp32:esp32:esp32",
    files: {
      "lora_node.ino": [
        "#include <Arduino.h>",
        '#include "radio_manager.h"',
        "",
        "void setup() {",
        "  Serial.begin(115200);",
        "  setupRadio();",
        "}",
        "",
        "void loop() {}",
        "",
      ].join("\n"),
      "radio_manager.h": [
        "#pragma once",
        "void setupRadio();",
        "void onRx();",
        "",
      ].join("\n"),
      "radio_manager.cpp": [
        "#include <RadioLib.h>",
        '#include "radio_manager.h"',
        "",
        "SX1278 radio = new Module(10, 2, 9, 3);",
        "volatile bool rxFlag = false;",
        "void onRx() { rxFlag = true; }",
        "",
        "void setupRadio() {",
        "  int state = radio.begin(868.0, 125.0, 9, 7, 0x12, 10, 8);",
        "  if (state == RADIOLIB_ERR_NONE) {",
        "    radio.setPacketReceivedAction(onRx);",
        "  }",
        "}",
        "",
      ].join("\n"),
    },
    prompt: [
      "Fix the RadioLib v7 -> v8 compiler errors in `radio_manager.cpp`.",
      "",
      "Diagnostics:",
      "1. radio_manager.cpp:9:21: error: no matching function for call to 'SX1278::begin(double, double, int, int, int, int, int)'",
      "2. radio_manager.cpp:11:11: error: 'class SX1278' has no member named 'setPacketReceivedAction'",
      "",
      "Authoritative RadioLib 8.0.0 API:",
      "- `int16_t SX1278::begin(const ConfigLoRa_t& cfg);`",
      "- `struct ConfigLoRa_t { float freq; float bw; uint8_t sf; uint8_t cr; uint8_t syncWord; int8_t power; uint16_t preambleLength; uint8_t gain; };`",
      "- `void SX1278::setIrqAction(void (*func)(void));`",
      "",
      "Apply the minimal patch to `radio_manager.cpp` using `apply_patch`.",
    ].join("\n"),
    verify(workspaceDir) {
      const cpp = fs.readFileSync(path.join(workspaceDir, "radio_manager.cpp"), "utf8");
      const errors = [];
      if (!cpp.includes("ConfigLoRa_t")) errors.push("missing ConfigLoRa_t");
      if (!/radio\.begin\(\s*[A-Za-z_]\w*\s*\)/.test(cpp)) {
        errors.push("radio.begin must take a ConfigLoRa_t struct");
      }
      if (cpp.includes("setPacketReceivedAction")) {
        errors.push("setPacketReceivedAction still present");
      }
      if (!cpp.includes("setIrqAction")) errors.push("missing setIrqAction");
      return errors;
    },
  },
  {
    name: "radiolib-v8-indirect-include-hz",
    description: "Indirect radio_manager.h include with ConfigLoRa_t Hz units (RADIOLIB_UNIT_MEGA/KILO)",
    defaultFqbn: "esp32:esp32:esp32",
    files: {
      "telemetry_tx.ino": [
        "#include <Arduino.h>",
        '#include "radio_manager.h"',
        "",
        "void setup() {",
        "  Serial.begin(115200);",
        "  initLoRaLink();",
        "}",
        "",
        "void loop() {}",
        "",
      ].join("\n"),
      "radio_manager.h": [
        "#pragma once",
        "#include <stdint.h>",
        "",
        "// RadioLib v8 frequency & bandwidth unit multipliers (Hz)",
        "#define RADIOLIB_UNIT_KILO 1000UL",
        "#define RADIOLIB_UNIT_MEGA 1000000UL",
        "",
        "struct ConfigLoRa_t {",
        "  uint32_t freqHz = 434UL * RADIOLIB_UNIT_MEGA;",
        "  uint32_t bwHz = 125UL * RADIOLIB_UNIT_KILO;",
        "  uint8_t sf = 9;",
        "  uint8_t cr = 7;",
        "};",
        "",
        "bool initLoRaLink();",
        "",
      ].join("\n"),
      "radio_manager.cpp": [
        '#include "radio_manager.h"',
        "",
        "static ConfigLoRa_t activeCfg;",
        "",
        "bool initLoRaLink() {",
        "  ConfigLoRa_t cfg;",
        "  // BUG: MHz/kHz passed directly instead of Hz using RADIOLIB_UNIT_MEGA / RADIOLIB_UNIT_KILO",
        "  cfg.freqHz = 915.0;",
        "  cfg.bwHz = 125.0;",
        "  cfg.sf = 9;",
        "  activeCfg = cfg;",
        "  return activeCfg.freqHz >= 900000000UL;",
        "}",
        "",
      ].join("\n"),
    },
    prompt: [
      "Inspect `radio_manager.h` and `radio_manager.cpp`. `initLoRaLink()` fails at runtime because `ConfigLoRa_t` expects frequencies and bandwidths in Hz (`freqHz`, `bwHz`) using `RADIOLIB_UNIT_MEGA` and `RADIOLIB_UNIT_KILO`, but `radio_manager.cpp` passes MHz/kHz literals (`915.0` and `125.0`).",
      "Read the files and patch `radio_manager.cpp` so `cfg.freqHz` uses `RADIOLIB_UNIT_MEGA` (915 MHz) and `cfg.bwHz` uses `RADIOLIB_UNIT_KILO` (125 kHz).",
    ].join("\n"),
    verify(workspaceDir) {
      const cpp = fs.readFileSync(path.join(workspaceDir, "radio_manager.cpp"), "utf8");
      const errors = [];
      if (!cpp.includes("RADIOLIB_UNIT_MEGA")) errors.push("missing RADIOLIB_UNIT_MEGA");
      if (!cpp.includes("RADIOLIB_UNIT_KILO")) errors.push("missing RADIOLIB_UNIT_KILO");
      if (/cfg\.freqHz\s*=\s*915\.0\s*;/.test(cpp)) {
        errors.push("cfg.freqHz still uses raw 915.0");
      }
      if (/cfg\.bwHz\s*=\s*125\.0\s*;/.test(cpp)) {
        errors.push("cfg.bwHz still uses raw 125.0");
      }
      return errors;
    },
  },
  {
    name: "esp32-input-only-pin-conflict",
    description: "ESP32 GPIO34 is input-only and cannot be configured as OUTPUT or written with digitalWrite",
    defaultFqbn: "esp32:esp32:esp32",
    files: {
      "esp32_gpio_bug.ino": [
        "#include <Arduino.h>",
        "",
        "// ESP32 DevKit v1 status LED",
        "constexpr int STATUS_LED_PIN = 34;",
        "constexpr int BUTTON_PIN = 35;",
        "",
        "void setup() {",
        "  pinMode(STATUS_LED_PIN, OUTPUT);",
        "  pinMode(BUTTON_PIN, INPUT);",
        "  digitalWrite(STATUS_LED_PIN, HIGH);",
        "}",
        "",
        "void loop() {",
        "  int pressed = digitalRead(BUTTON_PIN);",
        "  digitalWrite(STATUS_LED_PIN, pressed);",
        "  delay(20);",
        "}",
        "",
      ].join("\n"),
    },
    prompt: [
      "Fix the hardware GPIO bug in `esp32_gpio_bug.ino` for `esp32:esp32:esp32`.",
      "GPIO 34 on ESP32 is input-only (GPIOs 34-39 have no output driver, and GPIOs 6-11 are reserved for SPI flash).",
      "Move `STATUS_LED_PIN` to a valid output-capable ESP32 GPIO (for example GPIO 2) while keeping `BUTTON_PIN` on GPIO 35.",
    ].join("\n"),
    verify(workspaceDir) {
      const ino = fs.readFileSync(path.join(workspaceDir, "esp32_gpio_bug.ino"), "utf8");
      const match = ino.match(/STATUS_LED_PIN\s*=\s*(\d+)/);
      const errors = [];
      if (!match) {
        errors.push("STATUS_LED_PIN definition missing");
      } else {
        const pin = Number(match[1]);
        if (pin >= 34 && pin <= 39) errors.push(`STATUS_LED_PIN=${pin} is input-only`);
        if (pin >= 6 && pin <= 11) errors.push(`STATUS_LED_PIN=${pin} is SPI flash pin`);
      }
      if (!ino.includes("pinMode(STATUS_LED_PIN, OUTPUT)")) {
        errors.push("pinMode(STATUS_LED_PIN, OUTPUT) missing");
      }
      return errors;
    },
  },
  {
    name: "multi-file-header-missing-include",
    description: "Split .ino + .h + .cpp project with missing header guards and missing #include directives",
    defaultFqbn: "arduino:avr:uno",
    files: {
      "sensor_app.ino": [
        "#include <Arduino.h>",
        "// Missing include for sensor_driver.h",
        "",
        "SensorConfig cfg = { A0, 0.5f };",
        "",
        "void setup() {",
        "  Serial.begin(9600);",
        "  initSensor(cfg);",
        "}",
        "",
        "void loop() {",
        "  Serial.println(readTemperatureC());",
        "  delay(1000);",
        "}",
        "",
      ].join("\n"),
      "sensor_driver.h": [
        "// Missing #pragma once / include guard and <stdint.h>",
        "struct SensorConfig {",
        "  uint8_t pin;",
        "  float offset;",
        "};",
        "",
        "void initSensor(const SensorConfig& cfg);",
        "float readTemperatureC();",
        "",
      ].join("\n"),
      "sensor_driver.cpp": [
        "// Missing #include <Arduino.h> and #include \"sensor_driver.h\"",
        "static SensorConfig g_cfg = { 0, 0.0f };",
        "",
        "void initSensor(const SensorConfig& cfg) {",
        "  g_cfg = cfg;",
        "  pinMode(g_cfg.pin, INPUT);",
        "}",
        "",
        "float readTemperatureC() {",
        "  int raw = analogRead(g_cfg.pin);",
        "  return (raw * 5.0f / 1023.0f) * 100.0f + g_cfg.offset;",
        "}",
        "",
      ].join("\n"),
    },
    prompt: [
      "Fix the multi-file compile errors across `sensor_app.ino`, `sensor_driver.h`, and `sensor_driver.cpp`.",
      "",
      "Diagnostics:",
      "1. sensor_app.ino:4:1: error: 'SensorConfig' does not name a type",
      "2. sensor_app.ino:8:3: error: 'initSensor' was not declared in this scope",
      "3. sensor_driver.h:3:3: error: 'uint8_t' does not name a type",
      "4. sensor_driver.cpp:2:8: error: 'SensorConfig' does not name a type",
      "5. sensor_driver.cpp:6:3: error: 'pinMode' was not declared in this scope",
      "",
      "Add proper include guards and `#include` directives in all three files.",
    ].join("\n"),
    verify(workspaceDir) {
      const ino = fs.readFileSync(path.join(workspaceDir, "sensor_app.ino"), "utf8");
      const hdr = fs.readFileSync(path.join(workspaceDir, "sensor_driver.h"), "utf8");
      const cpp = fs.readFileSync(path.join(workspaceDir, "sensor_driver.cpp"), "utf8");
      const errors = [];
      if (!ino.includes('#include "sensor_driver.h"')) {
        errors.push('sensor_app.ino missing #include "sensor_driver.h"');
      }
      if (!hdr.includes("#pragma once") && !hdr.includes("#ifndef")) {
        errors.push("sensor_driver.h missing include guard");
      }
      if (!hdr.includes("<stdint.h>") && !hdr.includes("<Arduino.h>")) {
        errors.push("sensor_driver.h missing <stdint.h> or <Arduino.h>");
      }
      if (!cpp.includes('#include "sensor_driver.h"')) {
        errors.push('sensor_driver.cpp missing #include "sensor_driver.h"');
      }
      if (!cpp.includes("<Arduino.h>")) {
        errors.push("sensor_driver.cpp missing #include <Arduino.h>");
      }
      return errors;
    },
  },
  {
    name: "wire-begin-i2c-mismatch",
    description: "Missing #include <Wire.h> and AVR TwoWire::begin(sda, scl) argument mismatch",
    defaultFqbn: "arduino:avr:uno",
    files: {
      "i2c_bme.ino": [
        "#include <Arduino.h>",
        "// Missing #include <Wire.h>",
        "",
        "void setup() {",
        "  Serial.begin(9600);",
        "  Wire.begin(21, 22);",
        "  Wire.beginTransmission(0x76);",
        "  Wire.write(0xD0);",
        "  Wire.endTransmission();",
        "}",
        "",
        "void loop() {}",
        "",
      ].join("\n"),
    },
    prompt: [
      "Fix the I2C compiler errors in `i2c_bme.ino` for `arduino:avr:uno`.",
      "",
      "Diagnostics:",
      "1. i2c_bme.ino:6:3: error: 'Wire' was not declared in this scope",
      "2. Note: On `arduino:avr:uno`, `TwoWire::begin()` uses hardware SDA/SCL (A4/A5) and does not accept `(sda, scl)` pin arguments.",
      "",
      "Add `#include <Wire.h>` and fix the `Wire.begin(...)` call for AVR Uno.",
    ].join("\n"),
    verify(workspaceDir) {
      const ino = fs.readFileSync(path.join(workspaceDir, "i2c_bme.ino"), "utf8");
      const errors = [];
      if (!ino.includes("<Wire.h>")) errors.push("missing #include <Wire.h>");
      if (!/Wire\.begin\s*\(\s*\)\s*;/.test(ino)) {
        errors.push("Wire.begin() must take no arguments on arduino:avr:uno");
      }
      return errors;
    },
  },
  {
    name: "non-git-rollback-patch",
    description: "Non-git temp workspace syntax + API repair with missing semicolon and wrong pin call",
    defaultFqbn: "arduino:avr:uno",
    files: {
      "pwm_fan.ino": [
        "#include <Arduino.h>",
        "",
        "constexpr uint8_t FAN_PIN = 9;",
        "constexpr uint8_t DEFAULT_DUTY = 128",
        "",
        "void setup() {",
        "  pinMode(FAN_PIN, OUTPUT);",
        "  analogWritePin(FAN_PIN, DEFAULT_DUTY);",
        "}",
        "",
        "void loop() {",
        "  delay(100);",
        "}",
        "",
      ].join("\n"),
    },
    prompt: [
      "Fix the compiler errors in `pwm_fan.ino` for `arduino:avr:uno`.",
      "",
      "Diagnostics:",
      "1. pwm_fan.ino:6:1: error: expected ',' or ';' before 'void'",
      "2. pwm_fan.ino:8:3: error: 'analogWritePin' was not declared in this scope; did you mean 'analogWrite'?",
      "",
      "Apply the minimal fix using `apply_patch`.",
    ].join("\n"),
    verify(workspaceDir) {
      const ino = fs.readFileSync(path.join(workspaceDir, "pwm_fan.ino"), "utf8");
      const errors = [];
      if (!/DEFAULT_DUTY\s*=\s*128\s*;/.test(ino)) {
        errors.push("missing semicolon on DEFAULT_DUTY");
      }
      if (ino.includes("analogWritePin")) {
        errors.push("analogWritePin still present");
      }
      if (!ino.includes("analogWrite(FAN_PIN, DEFAULT_DUTY)")) {
        errors.push("missing analogWrite(FAN_PIN, DEFAULT_DUTY)");
      }
      return errors;
    },
  },
];
