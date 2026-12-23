import test from "node:test";
import assert from "node:assert/strict";
import { parsePlotterLine, SerialLineAccumulator } from "./serialPlotterParser.ts";

test("parses single and multi-channel numeric telemetry", () => {
  assert.deepEqual(parsePlotterLine("58\r"), [{ name: "Value", value: 58 }]);
  assert.deepEqual(parsePlotterLine("12.5, -3.25, 0.001"), [
    { name: "Ch 1", value: 12.5 },
    { name: "Ch 2", value: -3.25 },
    { name: "Ch 3", value: 0.001 },
  ]);
  assert.deepEqual(parsePlotterLine("1.5e2\t2.5e-1 42"), [
    { name: "Ch 1", value: 150 },
    { name: "Ch 2", value: 0.25 },
    { name: "Ch 3", value: 42 },
  ]);
});

test("parses labeled key:value and key=value formats", () => {
  assert.deepEqual(parsePlotterLine("temp: 24.5, hum: 60"), [
    { name: "temp", value: 24.5 },
    { name: "hum", value: 60 },
  ]);
  assert.deepEqual(parsePlotterLine("ax=0.12 ay=-0.98 az=9.81"), [
    { name: "ax", value: 0.12 },
    { name: "ay", value: -0.98 },
    { name: "az", value: 9.81 },
  ]);
  assert.deepEqual(parsePlotterLine("Ch 1: 123; Ch 2: 456"), [
    { name: "Ch 1", value: 123 },
    { name: "Ch 2", value: 456 },
  ]);
});

test("rejects avrdude logs, prose, units, hex values, and system lines", () => {
  assert.deepEqual(parsePlotterLine("LED ON"), []);
  assert.deepEqual(parsePlotterLine("avrdude: Version 7.1"), []);
  assert.deepEqual(parsePlotterLine("Device signature = 0x1e950f"), []);
  assert.deepEqual(parsePlotterLine("Overriding Baud Rate : 115200"), []);
  assert.deepEqual(parsePlotterLine("Sketch uses 2862 bytes (8%)"), []);
  assert.deepEqual(parsePlotterLine("2862 bytes"), []);
  assert.deepEqual(parsePlotterLine("12ms"), []);
  assert.deepEqual(parsePlotterLine("[Serial Monitor] Connected to /dev/ttyUSB0 at 9600 baud"), []);
  assert.deepEqual(parsePlotterLine("[TX] 100"), []);
  assert.deepEqual(parsePlotterLine("Error reading sensor value: 42"), []);
});

test("strips ANSI escapes and optional wall-clock timestamps", () => {
  assert.deepEqual(parsePlotterLine("\x1b[32m[17:43:10.123] 77.5\x1b[0m"), [
    { name: "Value", value: 77.5 },
  ]);
});

test("SerialLineAccumulator reassembles split chunks across CR/LF boundaries", () => {
  const acc = new SerialLineAccumulator();
  assert.deepEqual(acc.pushChunk("5"), []);
  assert.deepEqual(acc.pushChunk("8\r"), []);
  assert.deepEqual(acc.pushChunk("\nLED ON\r\n9"), ["58", "LED ON"]);
  assert.deepEqual(acc.pushChunk("9\n"), ["99"]);

  acc.reset();
  assert.deepEqual(acc.pushChunk("12\n"), ["12"]);
});
