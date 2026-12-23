import test from "node:test";
import assert from "node:assert/strict";
import {
  boardOptionsKey,
  getBooleanSetting,
  getJsonSetting,
  getNumberSetting,
  getStringSetting,
  isLineEndingMode,
  isRecordString,
  isStringArray,
  setBooleanSetting,
  setJsonSetting,
  setNumberSetting,
  setStringSetting,
  setStorageForTests,
} from "./settingsStore.ts";
import { getErrorMessage, parseAppError, sanitizeCppCode } from "./utils.ts";
import { createMemoryStorage } from "./ai/testHarness.mjs";

test("settingsStore validates corrupt JSON and numeric bounds safely", () => {
  const storage = createMemoryStorage();
  setStorageForTests(storage);
  storage.setItem("bad_json", "{not valid");
  assert.deepEqual(getJsonSetting("bad_json", isStringArray, ["default"]), ["default"]);

  storage.setItem("wrong_shape", JSON.stringify({ nested: 42 }));
  assert.deepEqual(getJsonSetting("wrong_shape", isRecordString, {}), {});

  setJsonSetting("ok_arr", ["Serial.println", "digitalWrite"]);
  assert.deepEqual(getJsonSetting("ok_arr", isStringArray, []), ["Serial.println", "digitalWrite"]);

  setNumberSetting("height", 240);
  assert.equal(getNumberSetting("height", 200, 100, 600), 240);
  setNumberSetting("height", 9999);
  assert.equal(getNumberSetting("height", 200, 100, 600), 200);

  setBooleanSetting("wrap", true);
  assert.equal(getBooleanSetting("wrap", false), true);
  setStringSetting("wrap", null);
  assert.equal(getStringSetting("wrap", "unset"), "unset");
  assert.equal(isLineEndingMode("crlf"), true);
  assert.equal(isLineEndingMode("invalid"), false);
  assert.equal(boardOptionsKey("esp32:esp32:esp32"), "flashcode_board_options_esp32:esp32:esp32");
  setStorageForTests(undefined);
});

test("parseAppError and sanitizeCppCode handle AppError payloads and markdown fences", () => {
  assert.deepEqual(
    parseAppError({ code: "PortLocked", message: "/dev/ttyUSB0 busy" }),
    { code: "PortLocked", message: "/dev/ttyUSB0 busy" }
  );
  assert.deepEqual(
    parseAppError(JSON.stringify({ code: "PolicyBlocked", message: "Air-gapped mode enabled" })),
    { code: "PolicyBlocked", message: "Air-gapped mode enabled" }
  );
  assert.equal(getErrorMessage(new Error("boom")), "boom");
  assert.equal(sanitizeCppCode("```cpp\nvoid setup() {}\n```"), "void setup() {}");
});
