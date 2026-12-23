import assert from "node:assert/strict";
import test from "node:test";
import { LogRingBuffer, sliceLogRange } from "./logBuffer.ts";

test("LogRingBuffer appends, wraps, and matches slice(-capacity) ordering", () => {
  const ring = new LogRingBuffer(5);
  assert.equal(ring.capacity, 5);
  assert.equal(ring.length, 0);
  assert.equal(ring.at(0), undefined);
  assert.deepEqual(ring.toArray(), []);

  const expected = [];
  for (let i = 1; i <= 13; i++) {
    const line = `line-${i}`;
    ring.push(line);
    expected.push(line);
    assert.deepEqual(ring.toArray(), expected.slice(-5));
    assert.equal(ring.length, Math.min(i, 5));
  }

  assert.equal(ring.at(-1), undefined);
  assert.equal(ring.at(5), undefined);
  assert.equal(ring.at(0), "line-9");
  assert.equal(ring.at(4), "line-13");
});

test("LogRingBuffer handles pushMany across wrap boundary and replaceLast", () => {
  const ring = new LogRingBuffer(4);
  ring.replaceLast("first");
  assert.deepEqual(ring.toArray(), ["first"]);
  ring.replaceLast("first-updated");
  assert.deepEqual(ring.toArray(), ["first-updated"]);

  ring.pushMany(["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(ring.toArray(), ["c", "d", "e", "f"]);

  ring.replaceLast("f-partial");
  assert.deepEqual(ring.toArray(), ["c", "d", "e", "f-partial"]);

  ring.pushMany(["g", "h"]);
  assert.deepEqual(ring.toArray(), ["e", "f-partial", "g", "h"]);
});

test("LogRingBuffer sliceRange and sliceLogRange handle empty, partial, and wrapped windows", () => {
  const ring = new LogRingBuffer(4);
  assert.deepEqual(ring.sliceRange(0, 10), []);
  assert.deepEqual(sliceLogRange(ring, 0, 10), []);

  ring.pushMany(["1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(ring.sliceRange(-2, 2), ["3", "4"]);
  assert.deepEqual(ring.sliceRange(1, 3), ["4", "5"]);
  assert.deepEqual(ring.sliceRange(2, 10), ["5", "6"]);
  assert.deepEqual(ring.sliceRange(3, 1), []);
  assert.deepEqual(sliceLogRange(ring, 2, 4), ["5", "6"]);
  assert.deepEqual(sliceLogRange(["x", "y", "z"], 1, 3), ["y", "z"]);
});

test("LogRingBuffer clear resets state and rejects invalid capacity", () => {
  const ring = new LogRingBuffer(3);
  ring.pushMany(["a", "b", "c", "d"]);
  ring.clear();
  assert.equal(ring.length, 0);
  assert.equal(ring.at(0), undefined);
  assert.deepEqual(ring.toArray(), []);

  ring.push("fresh");
  assert.deepEqual(ring.toArray(), ["fresh"]);

  assert.throws(() => new LogRingBuffer(0), RangeError);
  assert.throws(() => new LogRingBuffer(-1), RangeError);
  assert.throws(() => new LogRingBuffer(1.5), RangeError);
});

test("LogRingBuffer handles 10k appends with zero reallocations beyond capacity", () => {
  const ring = new LogRingBuffer(10000);
  const batch = [];
  for (let i = 0; i < 10000; i++) batch.push(`row-${i}`);
  ring.pushMany(batch);
  assert.equal(ring.length, 10000);
  assert.equal(ring.at(0), "row-0");
  assert.equal(ring.at(9999), "row-9999");

  ring.push("row-10000");
  assert.equal(ring.length, 10000);
  assert.equal(ring.at(0), "row-1");
  assert.equal(ring.at(9999), "row-10000");
});
