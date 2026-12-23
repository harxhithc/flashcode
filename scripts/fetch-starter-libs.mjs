import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const LIBS_DIR = path.join(ROOT, "src-tauri", "resources", "starter-libs");
const MANIFEST_PATH = path.join(LIBS_DIR, "manifest.json");
const INDEX_URL = "https://downloads.arduino.cc/libraries/library_index.json.gz";

const CURATED_LIBRARIES = [
  "ArduinoJson",
  "Adafruit BusIO",
  "Adafruit NeoPixel",
  "Adafruit GFX Library",
  "Adafruit SSD1306",
  "Adafruit Unified Sensor",
  "Adafruit BME280 Library",
  "Adafruit BMP280 Library",
  "Adafruit MPU6050",
  "DHT sensor library",
  "PubSubClient",
  "ESP32Servo",
  "LiquidCrystal I2C",
  "Servo",
  "FastLED",
  "U8g2",
  "OneWire",
  "DallasTemperature",
  "RTClib",
  "AccelStepper",
  "IRremote",
  "MFRC522",
  "Keypad",
  "TinyGPSPlus",
  "RF24",
  "Bounce2",
  "OneButton",
  "HX711 Arduino Library",
  "NTPClient",
  "WebSockets",
];

function sanitizeFileName(name) {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_");
}

function compareSemver(a, b) {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

async function main() {
  const force = process.argv.includes("--force");
  fs.mkdirSync(LIBS_DIR, { recursive: true });

  if (!force && fs.existsSync(MANIFEST_PATH)) {
    const existing = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    const allPresent =
      Array.isArray(existing.libraries) &&
      existing.libraries.length > 0 &&
      existing.libraries.every((entry) => fs.existsSync(path.join(LIBS_DIR, entry.zipFile)));
    if (allPresent) {
      console.log(`[starter-libs] All ${existing.libraries.length} starter libraries already cached.`);
      return;
    }
  }

  console.log("[starter-libs] Fetching official Arduino library index...");
  const idxRes = await fetch(INDEX_URL, { redirect: "follow" });
  if (!idxRes.ok) {
    throw new Error(`HTTP ${idxRes.status} fetching ${INDEX_URL}`);
  }
  const idxBuf = zlib.gunzipSync(Buffer.from(await idxRes.arrayBuffer()));
  const idxJson = JSON.parse(idxBuf.toString("utf8"));

  const latestByName = new Map();
  for (const lib of idxJson.libraries || []) {
    if (!CURATED_LIBRARIES.includes(lib.name)) continue;
    const prev = latestByName.get(lib.name);
    if (!prev || compareSemver(lib.version || "0.0.0", prev.version || "0.0.0") > 0) {
      latestByName.set(lib.name, lib);
    }
  }

  const manifestEntries = [];
  for (const name of CURATED_LIBRARIES) {
    const lib = latestByName.get(name);
    if (!lib || !lib.url) {
      console.warn(`[starter-libs] Warning: '${name}' not found in Arduino index; skipping.`);
      continue;
    }
    const zipFile = `${sanitizeFileName(name)}.zip`;
    const outPath = path.join(LIBS_DIR, zipFile);
    const expectedHash = (lib.checksum || "").replace(/^SHA-256:/i, "").toLowerCase();

    console.log(`[starter-libs] Downloading ${name} v${lib.version}...`);
    const zipRes = await fetch(lib.url, { redirect: "follow" });
    if (!zipRes.ok) {
      throw new Error(`HTTP ${zipRes.status} downloading ${lib.url}`);
    }
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const actualHash = crypto.createHash("sha256").update(zipBuf).digest("hex");
    if (expectedHash && actualHash !== expectedHash) {
      throw new Error(`SHA-256 mismatch for ${name}: expected ${expectedHash}, got ${actualHash}`);
    }
    fs.writeFileSync(outPath, zipBuf);
    manifestEntries.push({
      name,
      folderName: sanitizeFileName(name),
      version: lib.version,
      zipFile,
      sha256: actualHash,
      sizeBytes: zipBuf.length,
    });
  }

  fs.writeFileSync(
    MANIFEST_PATH,
    JSON.stringify(
      {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        libraries: manifestEntries,
      },
      null,
      2
    )
  );
  console.log(`[starter-libs] Prepared ${manifestEntries.length} verified starter libraries.`);
}

main().catch((err) => {
  console.error("[starter-libs] Failed:", err);
  process.exit(1);
});
