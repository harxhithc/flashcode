import test from "node:test";
import assert from "node:assert/strict";
import {
  extractBacktraceAddresses,
  detectBacktraceBlocks,
} from "./backtraceParser.ts";

test("extractBacktraceAddresses parses ESP32 PC:SP pairs and PC registers", () => {
  const sample = `
Guru Meditation Error: Core  1 panic'ed (LoadProhibited). Exception was unhandled.
PC      : 0x400d1234  PS      : 0x00060030  A0      : 0x800d5678
Backtrace: 0x400d1234:0x3ffb1230 0x400d5678:0x3ffb1250 0x40089abc:0x3ffb1280
`;
  const addrs = extractBacktraceAddresses(sample);
  assert.deepEqual(addrs, ["0x400d1234", "0x400d5678", "0x40089abc"]);
});

test("detectBacktraceBlocks identifies crash blocks from serial lines without duplicates", () => {
  const lines = [
    "[12:00:01] Booting firmware...",
    "Guru Meditation Error: Core 0 panic'ed (InstrFetchProhibited)",
    "Backtrace: 0x400d1010:0x3ffb0010 0x400d2020:0x3ffb0030",
    "Rebooting...",
  ];
  const blocks = detectBacktraceBlocks(lines);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].addresses, ["0x400d1010", "0x400d2020"]);
});
