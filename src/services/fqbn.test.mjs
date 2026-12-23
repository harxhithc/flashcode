import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSketchYaml,
  constructFullFqbn,
  detectBoardFamily,
  extractPlatformId,
  getBaseFqbn,
  parseFqbnOptions,
  resolveBestMatchingBoard,
} from "./fqbn.ts";

test("getBaseFqbn strips board options and trims whitespace", () => {
  assert.equal(getBaseFqbn("arduino:avr:uno"), "arduino:avr:uno");
  assert.equal(
    getBaseFqbn("esp32:esp32:esp32s3:FlashSize=16M,PSRAM=opi"),
    "esp32:esp32:esp32s3"
  );
  assert.equal(getBaseFqbn("  arduino:avr:nano  "), "arduino:avr:nano");
  assert.equal(getBaseFqbn(""), "");
});

test("constructFullFqbn joins non-empty options deterministically", () => {
  assert.equal(constructFullFqbn("arduino:avr:uno"), "arduino:avr:uno");
  assert.equal(
    constructFullFqbn("esp32:esp32:esp32s3", { FlashSize: "16M", PSRAM: "opi" }),
    "esp32:esp32:esp32s3:FlashSize=16M,PSRAM=opi"
  );
  assert.equal(
    constructFullFqbn("esp32:esp32:esp32s3:FlashSize=8M", { PSRAM: "qio" }),
    "esp32:esp32:esp32s3:PSRAM=qio"
  );
  assert.equal(constructFullFqbn("arduino:avr:uno", { Empty: "" }), "arduino:avr:uno");
});

test("parseFqbnOptions round-trips base and options", () => {
  const parsed = parseFqbnOptions("esp32:esp32:esp32s3:FlashSize=16M,PSRAM=opi");
  assert.equal(parsed.baseFqbn, "esp32:esp32:esp32s3");
  assert.deepEqual(parsed.options, { FlashSize: "16M", PSRAM: "opi" });
  assert.deepEqual(parseFqbnOptions(""), { baseFqbn: "", options: {} });
});

test("extractPlatformId extracts vendor:arch and rejects malformed FQBNs", () => {
  assert.equal(extractPlatformId("arduino:avr:uno"), "arduino:avr");
  assert.equal(extractPlatformId("esp32:esp32:esp32s3:FlashSize=16M"), "esp32:esp32");
  assert.equal(extractPlatformId("  rp2040:rp2040:rpipico  "), "rp2040:rp2040");
  assert.equal(extractPlatformId("uno"), "");
  assert.equal(extractPlatformId(":"), "");
});

test("detectBoardFamily classifies FQBNs and human-readable names", () => {
  assert.equal(detectBoardFamily("esp32:esp32:esp32s3"), "esp32s3");
  assert.equal(detectBoardFamily("ESP32-S3 DevKit"), "esp32s3");
  assert.equal(detectBoardFamily("esp32:esp32:esp32doit"), "esp32");
  assert.equal(detectBoardFamily("esp8266:esp8266:nodemcuv2"), "esp8266");
  assert.equal(detectBoardFamily("rp2040:rp2040:rpipico"), "rp2040");
  assert.equal(detectBoardFamily("Raspberry Pi Pico"), "rp2040");
  assert.equal(detectBoardFamily("STMicroelectronics:stm32:GenF1"), "stm32");
  assert.equal(detectBoardFamily("arduino:avr:uno"), "uno");
  assert.equal(detectBoardFamily("Arduino Mega 2560"), "uno");
  assert.equal(detectBoardFamily("my-custom-board"), "generic");
  assert.equal(detectBoardFamily(""), "generic");
});

test("buildSketchYaml generates reproducible arduino-cli YAML with and without version", () => {
  const pinned = buildSketchYaml({
    fqbn: "arduino:avr:nano:cpu=atmega328",
    platformVersion: "1.8.7",
  });
  assert.match(pinned, /^# Reproducible Arduino CLI build profile/m);
  assert.match(pinned, /^\s{4}fqbn: arduino:avr:nano:cpu=atmega328$/m);
  assert.match(pinned, /^\s{6}- platform: arduino:avr \(1\.8\.7\)$/m);
  assert.match(pinned, /^default_profile: default$/m);

  const unpinned = buildSketchYaml({
    fqbn: "esp32:esp32:esp32cam:FlashFreq=80",
    profileName: "bad name!",
  });
  assert.match(unpinned, /^\s{6}- platform: esp32:esp32$/m);
  assert.match(unpinned, /^default_profile: default$/m);
});

test("buildSketchYaml rejects invalid FQBN inputs explicitly", () => {
  assert.throws(() => buildSketchYaml({ fqbn: "" }), /valid board FQBN/i);
  assert.throws(() => buildSketchYaml({ fqbn: "esp32" }), /valid board FQBN/i);
});

test("resolveBestMatchingBoard picks exact variant and never falls back to wrong variant", () => {
  const catalog = [
    { name: "Arduino UNO", fqbn: "arduino:avr:uno" },
    { name: "Arduino Nano", fqbn: "arduino:avr:nano" },
    { name: "ESP32 Dev Module", fqbn: "esp32:esp32:esp32" },
    { name: "AI Thinker ESP32-CAM", fqbn: "esp32:esp32:esp32cam" },
  ];
  assert.equal(resolveBestMatchingBoard(catalog, "esp32:esp32:esp32cam")?.fqbn, "esp32:esp32:esp32cam");
  assert.equal(resolveBestMatchingBoard(catalog, "esp32-cam")?.fqbn, "esp32:esp32:esp32cam");
  assert.equal(resolveBestMatchingBoard(catalog, "Arduino Nano")?.fqbn, "arduino:avr:nano");
  assert.equal(resolveBestMatchingBoard(catalog, "esp32"), catalog[2]);
  assert.equal(resolveBestMatchingBoard(catalog.slice(0, 3), "esp32:esp32:esp32cam"), null);
});
