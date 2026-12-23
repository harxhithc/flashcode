import {
  detectBoardFamily,
  detectBoardVariantToken,
  getBaseFqbn,
  type BoardFamily,
} from "./fqbn.ts";

export type { BoardFamily };

export interface BoardDiagnostic {
  detectedFamily: BoardFamily;
  suggestedFqbn: string;
  suggestedBoardLabel: string;
  evidence: string[];
  message: string;
}

const ESP32_STRONG_HEADERS = [
  "esp_bt.h",
  "esp_sleep.h",
  "esp_wifi.h",
  "esp_system.h",
  "esp_camera.h",
  "esp_now.h",
  "esp_log.h",
  "bluetoothserial.h",
  "bledevice.h",
  "esp32servo.h",
  "webserver.h",
  "httpclient.h",
  "preferences.h",
  "wificlientsecure.h",
  "espmdns.h",
  "nvs_flash.h",
  "freertos/freertos.h",
  "driver/gpio.h",
];

const ESP32_API_PATTERNS = [/\bledcSetup\s*\(/, /\bledcAttach\s*\(/, /\bxTaskCreate\s*\(/];
const ESP8266_HEADERS = ["esp8266wifi.h", "esp8266webserver.h", "esp8266httpclient.h", "esp8266mdns.h"];
const RP2040_HEADERS = ["pico/stdlib.h", "hardware/pio.h", "hardware/pwm.h"];
const AVR_ONLY_HEADERS = ["avr/io.h", "avr/interrupt.h"];

const ESP32_VARIANT_TARGETS: Record<string, { fqbn: string; label: string }> = {
  esp32cam: { fqbn: "esp32:esp32:esp32cam", label: "AI Thinker ESP32-CAM" },
  esp32s3: { fqbn: "esp32:esp32:esp32s3", label: "ESP32S3 Dev Module" },
  esp32s2: { fqbn: "esp32:esp32:esp32s2", label: "ESP32S2 Dev Module" },
  esp32c3: { fqbn: "esp32:esp32:esp32c3", label: "ESP32C3 Dev Module" },
  esp32c6: { fqbn: "esp32:esp32:esp32c6", label: "ESP32C6 Dev Module" },
};

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function extractHeaders(cleanCode: string): string[] {
  const headers: string[] = [];
  const regex = /^\s*#include\s*[<"]([^>"]+)[>"]/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleanCode)) !== null) {
    if (match[1]) headers.push(match[1].trim());
  }
  return headers;
}

function currentBoardFamily(board?: { name?: string; fqbn?: string } | null): BoardFamily {
  return detectBoardFamily(board?.fqbn || board?.name || "");
}

/**
 * Statically detects clear target-architecture and board-variant mismatches
 * between sketch code, user intent, and the currently selected board.
 */
export function analyzeBoardMismatch(
  code: string,
  board?: { name?: string; fqbn?: string } | null,
  userIntent?: string
): BoardDiagnostic | null {
  const intent = (userIntent || "").trim();
  if ((!code.trim() && !intent) || !board) return null;

  const clean = stripComments(code);
  const headers = extractHeaders(clean);
  const activeFamily = currentBoardFamily(board);
  const activeBase = getBaseFqbn(board.fqbn || "").toLowerCase();
  const activeVariant = detectBoardVariantToken(`${board.fqbn || ""} ${board.name || ""}`);
  const boardLabel = board.name || board.fqbn || "Selected Board";

  const hasEspCameraHeader = headers.some((h) => h.toLowerCase() === "esp_camera.h");
  const hasCamPinMacros =
    /\bCAMERA_MODEL_AI_THINKER\b/.test(clean) ||
    (/\bVSYNC_GPIO_NUM\b/.test(clean) && /\bPCLK_GPIO_NUM\b/.test(clean));
  const intentVariant = intent ? detectBoardVariantToken(intent) : null;

  if (
    activeVariant !== "esp32cam" &&
    (hasEspCameraHeader || hasCamPinMacros || intentVariant === "esp32cam")
  ) {
    const evidence: string[] = [];
    if (hasEspCameraHeader) evidence.push("esp_camera.h");
    if (/\bCAMERA_MODEL_AI_THINKER\b/.test(clean)) evidence.push("CAMERA_MODEL_AI_THINKER");
    else if (hasCamPinMacros) evidence.push("ESP32-CAM pinout");
    if (intentVariant === "esp32cam" && evidence.length === 0) evidence.push("ESP32-CAM request");
    return {
      detectedFamily: "esp32",
      suggestedFqbn: "esp32:esp32:esp32cam",
      suggestedBoardLabel: "AI Thinker ESP32-CAM",
      evidence: evidence.slice(0, 3),
      message: `Sketch targets ESP32-CAM (${evidence.join(", ")}), but selected board is ${boardLabel}.`,
    };
  }

  if (intentVariant && intentVariant in ESP32_VARIANT_TARGETS && activeVariant !== intentVariant) {
    const target = ESP32_VARIANT_TARGETS[intentVariant]!;
    return {
      detectedFamily: intentVariant === "esp32s3" ? "esp32s3" : "esp32",
      suggestedFqbn: target.fqbn,
      suggestedBoardLabel: target.label,
      evidence: [`${intentVariant} request`],
      message: `Request targets ${target.label}, but selected board is ${boardLabel}.`,
    };
  }

  const isAnyEsp32Board = activeFamily === "esp32" || activeFamily === "esp32s3" || activeBase.startsWith("esp32:");
  if (!isAnyEsp32Board) {
    const esp32Evidence = headers.filter((h) =>
      ESP32_STRONG_HEADERS.includes(h.toLowerCase())
    );
    if (
      headers.some((h) => h.toLowerCase() === "wifi.h") &&
      (esp32Evidence.length > 0 || ESP32_API_PATTERNS.some((p) => p.test(clean)))
    ) {
      esp32Evidence.unshift("WiFi.h");
    }
    if (esp32Evidence.length > 0) {
      const unique = [...new Set(esp32Evidence)].slice(0, 3);
      return {
        detectedFamily: "esp32",
        suggestedFqbn: "esp32:esp32:esp32",
        suggestedBoardLabel: "ESP32 Dev Module",
        evidence: unique,
        message: `Sketch uses ESP32 APIs (${unique.join(", ")}), but selected board is ${boardLabel}.`,
      };
    }
  }

  if (activeFamily !== "esp8266") {
    const esp8266Evidence = headers.filter((h) =>
      ESP8266_HEADERS.includes(h.toLowerCase())
    );
    if (esp8266Evidence.length > 0) {
      return {
        detectedFamily: "esp8266",
        suggestedFqbn: "esp8266:esp8266:nodemcuv2",
        suggestedBoardLabel: "NodeMCU 1.0 (ESP-12E)",
        evidence: esp8266Evidence.slice(0, 3),
        message: `Sketch uses ESP8266 headers (${esp8266Evidence.slice(0, 2).join(", ")}), but selected board is ${boardLabel}.`,
      };
    }
  }

  if (activeFamily !== "rp2040") {
    const picoEvidence = headers.filter((h) =>
      RP2040_HEADERS.includes(h.toLowerCase())
    );
    if (picoEvidence.length > 0) {
      return {
        detectedFamily: "rp2040",
        suggestedFqbn: "rp2040:rp2040:rpipico",
        suggestedBoardLabel: "Raspberry Pi Pico",
        evidence: picoEvidence.slice(0, 3),
        message: `Sketch uses RP2040 SDK headers (${picoEvidence.slice(0, 2).join(", ")}), but selected board is ${boardLabel}.`,
      };
    }
  }

  if (isAnyEsp32Board || activeFamily === "esp8266" || activeFamily === "rp2040") {
    const avrEvidence = headers.filter((h) =>
      AVR_ONLY_HEADERS.includes(h.toLowerCase())
    );
    if (avrEvidence.length > 0) {
      return {
        detectedFamily: "uno",
        suggestedFqbn: "arduino:avr:uno",
        suggestedBoardLabel: "Arduino UNO",
        evidence: avrEvidence.slice(0, 3),
        message: `Sketch uses AVR-only headers (${avrEvidence.join(", ")}), which are incompatible with ${boardLabel}.`,
      };
    }
  }

  return null;
}
