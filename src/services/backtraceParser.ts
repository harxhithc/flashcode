export interface DecodedFrame {
  address: string;
  functionName: string;
  filePath?: string | null;
  line?: number | null;
  column?: number | null;
}

export interface DetectedBacktraceBlock {
  id: string;
  headerLine: string;
  addresses: string[];
  rawText: string;
}

const BACKTRACE_LINE_RE = /\bBacktrace:\s*((?:0x[0-9a-fA-F]{6,8}(?::0x[0-9a-fA-F]{6,8})?\s*)+)/i;
const PC_LINE_RE = /\b(?:PC|EPC1|EXCVADDR|LR)\s*:\s*(0x[0-9a-fA-F]{6,8})\b/gi;
const GURU_RE = /Guru Meditation Error|Panic'ed|HardFault|Stack smashing|abort\(\) was called/i;
const HEX_ADDR_RE = /\b(0x[0-9a-fA-F]{6,8})(?::0x[0-9a-fA-F]{6,8})?\b/g;

/**
 * Extracts instruction/program-counter hex addresses from a crash/backtrace text block.
 * For ESP32 `PC:SP` pairs (`0x400d1234:0x3ffb1230`), only the `PC` (left-hand) address is kept.
 */
export function extractBacktraceAddresses(text: string): string[] {
  const addresses: string[] = [];
  const seen = new Set<string>();

  const btMatch = text.match(BACKTRACE_LINE_RE);
  if (btMatch?.[1]) {
    let m: RegExpExecArray | null;
    HEX_ADDR_RE.lastIndex = 0;
    while ((m = HEX_ADDR_RE.exec(btMatch[1])) !== null) {
      const addr = (m[1] ?? "").toLowerCase();
      if (addr && !seen.has(addr)) {
        seen.add(addr);
        addresses.push(addr);
      }
    }
  }

  let pcMatch: RegExpExecArray | null;
  PC_LINE_RE.lastIndex = 0;
  while ((pcMatch = PC_LINE_RE.exec(text)) !== null) {
    const addr = (pcMatch[1] ?? "").toLowerCase();
    if (addr && !seen.has(addr)) {
      seen.add(addr);
      addresses.push(addr);
    }
  }

  if (addresses.length === 0 && GURU_RE.test(text)) {
    let m: RegExpExecArray | null;
    HEX_ADDR_RE.lastIndex = 0;
    while ((m = HEX_ADDR_RE.exec(text)) !== null) {
      const addr = (m[1] ?? "").toLowerCase();
      if (/^0x(40|08|10|20)/.test(addr) && !seen.has(addr)) {
        seen.add(addr);
        addresses.push(addr);
      }
    }
  }

  return addresses;
}

/**
 * Scans serial monitor log lines and returns detected crash/backtrace blocks.
 */
export function detectBacktraceBlocks(lines: string[]): DetectedBacktraceBlock[] {
  const blocks: DetectedBacktraceBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (BACKTRACE_LINE_RE.test(line) || GURU_RE.test(line)) {
      const windowSlice = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 6));
      const rawText = windowSlice.join("\n");
      const addresses = extractBacktraceAddresses(rawText);
      if (addresses.length > 0) {
        const id = `${i}:${addresses.join(",")}`;
        if (!blocks.some((b) => b.addresses.join(",") === addresses.join(","))) {
          blocks.push({
            id,
            headerLine: line.trim(),
            addresses,
            rawText,
          });
        }
      }
    }
  }
  return blocks;
}
