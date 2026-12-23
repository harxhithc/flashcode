import test from "node:test";
import assert from "node:assert/strict";
import { formatHexDump, formatHexDumpText } from "./serialHexFormatter.ts";

test("formatHexDump formats 16-byte lines with offset, split hex, and ASCII", () => {
  const bytes = Array.from(Buffer.from("Hello UART\r\n", "ascii"));
  const lines = formatHexDump(bytes, 0);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].offset, "0000");
  assert.equal(lines[0].ascii, "Hello UART..");
  assert.equal(
    lines[0].formatted,
    "0000: 48 65 6C 6C 6F 20 55 41  52 54 0D 0A              |Hello UART..|"
  );
});

test("formatHexDump handles binary 0x00..0xFF and multi-line offsets", () => {
  const bytes = new Uint8Array(20);
  for (let i = 0; i < 20; i++) bytes[i] = i === 0 ? 0x00 : i === 19 ? 0xff : 0x41;
  const textLines = formatHexDumpText(bytes, 0x10);
  assert.equal(textLines.length, 2);
  assert.ok(textLines[0].startsWith("0010: 00 41 41"));
  assert.ok(textLines[1].startsWith("0020: 41 41 41 FF"));
});
