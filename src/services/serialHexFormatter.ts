export interface HexLine {
  offset: string;
  hexLeft: string;
  hexRight: string;
  ascii: string;
  formatted: string;
}

/**
 * Formats a byte buffer into classic 16-byte-per-line hex + ASCII dump lines:
 * `0000: 48 65 6C 6C 6F 20 55 41  52 54 0D 0A              |Hello UART..|`
 */
export function formatHexDump(
  bytes: Uint8Array | number[],
  baseOffset = 0
): HexLine[] {
  const len = bytes.length;
  if (len === 0) return [];

  const lines: HexLine[] = [];
  for (let i = 0; i < len; i += 16) {
    const offset = (baseOffset + i).toString(16).toUpperCase().padStart(4, "0");
    const leftParts: string[] = [];
    const rightParts: string[] = [];
    let ascii = "";

    for (let j = 0; j < 16; j++) {
      if (i + j < len) {
        const b = (bytes[i + j] ?? 0) & 0xff;
        const hex = b.toString(16).toUpperCase().padStart(2, "0");
        if (j < 8) leftParts.push(hex);
        else rightParts.push(hex);
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        if (j < 8) leftParts.push("  ");
        else rightParts.push("  ");
      }
    }

    const hexLeft = leftParts.join(" ");
    const hexRight = rightParts.join(" ");
    const formatted = `${offset}: ${hexLeft}  ${hexRight}  |${ascii}|`;
    lines.push({ offset, hexLeft, hexRight, ascii, formatted });
  }

  return lines;
}

export function formatHexDumpText(
  bytes: Uint8Array | number[],
  baseOffset = 0
): string[] {
  return formatHexDump(bytes, baseOffset).map((l) => l.formatted);
}
