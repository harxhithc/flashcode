import { detectBoardFamily } from "./fqbn.ts";
import type { BoardFamily } from "./boardPinouts.ts";
import { isTauri, invokeCommand } from "./ipc.ts";

export interface PinUsageRef {
  pin: number;
  label: string;
  operation: string;
  file: string;
  line: number;
  symbol?: string | null;
}

export interface PinDiagnostic {
  pin: number;
  severity: "conflict" | "warning" | string;
  title: string;
  message: string;
  file: string;
  line: number;
}

export interface PinScanReport {
  fqbn: string;
  boardFamily: string;
  usages: PinUsageRef[];
  diagnostics: PinDiagnostic[];
  conflictCount: number;
  warningCount: number;
}

function stripLineComments(line: string, inBlockComment: boolean): { cleaned: string; inBlockComment: boolean } {
  let out = "";
  let i = 0;
  let block = inBlockComment;
  while (i < line.length) {
    if (block) {
      if (line[i] === "*" && line[i + 1] === "/") {
        block = false;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (line[i] === "/" && line[i + 1] === "*") {
      block = true;
      i += 2;
      continue;
    }
    if (line[i] === "/" && line[i + 1] === "/") {
      break;
    }
    out += line[i];
    i += 1;
  }
  return { cleaned: out, inBlockComment: block };
}

function resolvePinExpr(raw: string, constants: Map<string, number>, family: BoardFamily): number | null {
  const token = raw.trim().replace(/^GPIO_NUM_/i, "");
  if (/^\d+$/.test(token)) {
    const n = Number(token);
    return n <= 60 ? n : null;
  }
  if (token === "LED_BUILTIN") {
    if (family === "esp32" || family === "esp8266") return 2;
    if (family === "rp2040") return 25;
    return 13;
  }
  if (family === "uno" && /^A([0-5])$/.test(token)) {
    return 14 + Number(token.slice(1));
  }
  return constants.get(token) ?? null;
}

/**
 * Lightweight browser/unit-test fallback scanner mirroring the Rust engine rules.
 */
export function scanSketchCodeFallback(
  files: Array<{ name: string; content: string }>,
  fqbn: string
): PinScanReport {
  const family = detectBoardFamily(fqbn);
  const constants = new Map<string, number>();
  const usages: PinUsageRef[] = [];

  for (const file of files) {
    let inBlock = false;
    const lines = file.content.split(/\r?\n/);
    for (const rawLine of lines) {
      const stripped = stripLineComments(rawLine, inBlock);
      inBlock = stripped.inBlockComment;
      const line = stripped.cleaned.trim();
      const defMatch = line.match(/^#define\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:GPIO_NUM_)?(\d+)\b/);
      if (defMatch && defMatch[1] && defMatch[2]) {
        constants.set(defMatch[1], Number(defMatch[2]));
      }
      const constMatch = line.match(
        /^(?:constexpr|const)\s+(?:unsigned\s+int|uint8_t|int|byte)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:GPIO_NUM_)?(\d+)\s*;/
      );
      if (constMatch && constMatch[1] && constMatch[2]) {
        constants.set(constMatch[1], Number(constMatch[2]));
      }
    }
  }

  for (const file of files) {
    let inBlock = false;
    const lines = file.content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const stripped = stripLineComments(rawLine, inBlock);
      inBlock = stripped.inBlockComment;
      const line = stripped.cleaned;
      const lineNum = idx + 1;

      const callRe = /\b(pinMode|digitalWrite|digitalRead|analogRead|analogWrite)\s*\(\s*([^,)]+)\s*(?:,\s*([^)]+))?\)/g;
      let m: RegExpExecArray | null;
      while ((m = callRe.exec(line)) !== null) {
        const fn = m[1];
        const arg0 = (m[2] ?? "").trim();
        const arg1 = (m[3] ?? "").trim();
        if (!fn || !arg0) continue;
        const pin = resolvePinExpr(arg0, constants, family);
        if (pin === null) continue;
        const operation =
          fn === "pinMode" && arg1
            ? `pinMode(${arg1})`
            : fn === "digitalWrite"
              ? "digitalWrite"
              : fn === "digitalRead"
                ? "digitalRead"
                : fn === "analogRead"
                  ? "analogRead"
                  : "analogWrite";
        usages.push({
          pin,
          label: `GPIO ${pin}`,
          operation,
          file: file.name,
          line: lineNum,
          symbol: /^\d+$/.test(arg0) ? null : arg0,
        });
      }

      const wireMatch = line.match(/\bWire\d*\.begin\s*\(\s*([^,)]+)\s*,\s*([^,)]+)/);
      if (wireMatch && wireMatch[1] && wireMatch[2]) {
        const sda = resolvePinExpr(wireMatch[1], constants, family);
        const scl = resolvePinExpr(wireMatch[2], constants, family);
        if (sda !== null) {
          usages.push({ pin: sda, label: `GPIO ${sda}`, operation: "Wire SDA", file: file.name, line: lineNum, symbol: null });
        }
        if (scl !== null) {
          usages.push({ pin: scl, label: `GPIO ${scl}`, operation: "Wire SCL", file: file.name, line: lineNum, symbol: null });
        }
      }
    });
  }

  const diagnostics: PinDiagnostic[] = [];
  const seen = new Set<string>();
  const pushDiag = (d: PinDiagnostic) => {
    const key = `${d.pin}:${d.title}:${d.file}:${d.line}`;
    if (!seen.has(key)) {
      seen.add(key);
      diagnostics.push(d);
    }
  };

  for (const u of usages) {
    if (
      family === "esp32" &&
      (u.pin === 34 || u.pin === 35 || u.pin === 36 || u.pin === 39) &&
      (u.operation.includes("OUTPUT") || u.operation === "digitalWrite" || u.operation === "analogWrite")
    ) {
      pushDiag({
        pin: u.pin,
        severity: "conflict",
        title: "Input-Only Pin",
        message: `GPIO ${u.pin} on ESP32 is input-only and cannot drive outputs.`,
        file: u.file,
        line: u.line,
      });
    }
    if ((family === "esp32" || family === "esp8266") && u.pin >= 6 && u.pin <= 11) {
      pushDiag({
        pin: u.pin,
        severity: "conflict",
        title: "Internal SPI Flash Pin",
        message: `GPIO ${u.pin} is connected to internal SPI flash; using it will crash or hang the MCU.`,
        file: u.file,
        line: u.line,
      });
    }
    if ((family === "esp32" || family === "esp32s3") && (u.pin === 0 || u.pin === 2 || u.pin === 12 || u.pin === 15)) {
      pushDiag({
        pin: u.pin,
        severity: "warning",
        title: "Boot Strapping Pin",
        message: `GPIO ${u.pin} is a boot strapping pin; external pulls may prevent booting or flashing.`,
        file: u.file,
        line: u.line,
      });
    }
  }

  const byPin = new Map<number, PinUsageRef[]>();
  for (const u of usages) {
    const list = byPin.get(u.pin) ?? [];
    list.push(u);
    byPin.set(u.pin, list);
  }
  for (const [pin, list] of byPin.entries()) {
    const roles = new Set<string>();
    for (const u of list) {
      if (u.operation.startsWith("Wire")) roles.add("I2C");
      else if (u.operation.startsWith("SPI")) roles.add("SPI");
      else if (u.operation.startsWith("UART")) roles.add("UART");
      else if (u.operation === "analogRead") roles.add("ADC");
      // GPIO input mode and digitalRead are compatible with ADC/peripheral reads.
      else if (u.operation === "pinMode(INPUT)" || u.operation === "pinMode(INPUT_PULLUP)") continue;
      else if (u.operation === "digitalRead") continue;
      else if (u.operation === "pinMode(OUTPUT)" || u.operation === "digitalWrite" || u.operation === "analogWrite") roles.add("GPIO Output");
    }
    const first = list[0];
    if (roles.size > 1 && first) {
      pushDiag({
        pin,
        severity: "conflict",
        title: "Pin Peripheral Conflict",
        message: `Pin ${pin} is assigned to multiple conflicting roles (${Array.from(roles).join(", ")}).`,
        file: first.file,
        line: first.line,
      });
    }
  }

  const conflictCount = diagnostics.filter((d) => d.severity === "conflict").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;

  return {
    fqbn,
    boardFamily: family,
    usages,
    diagnostics,
    conflictCount,
    warningCount,
  };
}

export function emptyPinScanReport(fqbn: string): PinScanReport {
  const family = detectBoardFamily(fqbn);
  return {
    fqbn,
    boardFamily: family,
    usages: [],
    diagnostics: [],
    conflictCount: 0,
    warningCount: 0,
  };
}

export async function scanSketchPins(
  sketchDir: string | undefined,
  fqbn: string,
  liveFiles: Array<{ name: string; content: string }> = []
): Promise<PinScanReport> {
  const cleanDir = sketchDir?.trim() || "";
  if (!cleanDir && liveFiles.length === 0) {
    return emptyPinScanReport(fqbn);
  }
  if (isTauri()) {
    return await invokeCommand<PinScanReport>("scan_sketch_pins", {
      sketchDir: cleanDir || null,
      fqbn,
      liveFiles,
    });
  }
  return scanSketchCodeFallback(liveFiles, fqbn);
}
