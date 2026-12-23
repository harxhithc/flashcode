import assert from "node:assert/strict";
import test from "node:test";
import {
  createFreshSessionPure,
  dedupeEmptySessionsPure,
  deriveSessionTitlePure,
  filterSessionsPure,
  getSavedHistorySessionsPure,
  isSessionArrayLike,
  isSessionEmptyPure,
  resolveCreateNewChat,
  resolveDeleteSession,
  resolveSwitchSession,
  serializeSessionsRoundTrip,
} from "./copilotSessions.ts";

const intro = { id: "intro", role: "flash", text: "Welcome", timestamp: 100 };

function makePopulated(id, title, userText, ts = 200) {
  return {
    id,
    title,
    createdAt: ts,
    updatedAt: ts,
    messages: [
      { ...intro, timestamp: ts },
      { id: `${id}-u1`, role: "user", text: userText, timestamp: ts + 1 },
    ],
  };
}

test("deriveSessionTitlePure strips markdown prefixes, newlines, and caps length", () => {
  assert.equal(deriveSessionTitlePure("###   blink an LED\nwith delay"), "Blink an LED");
  assert.equal(deriveSessionTitlePure("   ***   "), "Chat Session");
  const long = "implement a non-blocking millis state machine for esp32 pwm fan control";
  const titled = deriveSessionTitlePure(long);
  assert.ok(titled.endsWith("..."));
  assert.ok(titled.length <= 37);
  assert.equal(titled[0], "I");
});

test("dedupeEmptySessionsPure collapses duplicates and falls back to fresh session when empty", () => {
  const e1 = createFreshSessionPure(intro, 1000);
  const e2 = createFreshSessionPure(intro, 2000);
  const p1 = makePopulated("sess_pop", "SPI setup", "configure SPI pins");

  assert.equal(isSessionEmptyPure(e1), true);
  assert.equal(isSessionEmptyPure(p1), false);

  const deduped = dedupeEmptySessionsPure(
    [e1, e2, p1],
    () => createFreshSessionPure(intro, 3000),
    e2.id
  );
  assert.equal(deduped.sessions.length, 2);
  assert.equal(deduped.activeId, e2.id);
  assert.equal(getSavedHistorySessionsPure(deduped.sessions).length, 1);

  const fallback = dedupeEmptySessionsPure([], () => createFreshSessionPure(intro, 4000));
  assert.equal(fallback.sessions.length, 1);
  assert.equal(fallback.activeId, "sess_4000");

  const invalidPreferred = dedupeEmptySessionsPure(
    [p1],
    () => createFreshSessionPure(intro, 5000),
    "missing-id"
  );
  assert.equal(invalidPreferred.activeId, p1.id);
});

test("resolveCreateNewChat handles stay, reuse, and create transitions", () => {
  const e1 = createFreshSessionPure(intro, 1000);
  const e2 = createFreshSessionPure(intro, 2000);
  const p1 = makePopulated("sess_p1", "Blink", "blink led");

  const stay = resolveCreateNewChat(
    [e1, e2, p1],
    e2.id,
    e2.messages,
    () => createFreshSessionPure(intro, 9000)
  );
  assert.equal(stay.kind, "stay");
  assert.equal(stay.shouldPersistImmediately, true);
  assert.equal(stay.sessions.length, 2);
  assert.equal(stay.activeId, e2.id);

  const reuse = resolveCreateNewChat(
    [p1, e1, e2],
    p1.id,
    p1.messages,
    () => createFreshSessionPure(intro, 9000)
  );
  assert.equal(reuse.kind, "reuse");
  assert.equal(reuse.activeId, e1.id);
  assert.equal(reuse.sessions[0]?.id, e1.id);
  assert.equal(reuse.sessions.length, 2);

  const created = resolveCreateNewChat(
    [p1],
    p1.id,
    p1.messages,
    () => createFreshSessionPure(intro, 9000)
  );
  assert.equal(created.kind, "create");
  assert.equal(created.activeId, "sess_9000");
  assert.equal(created.sessions.length, 2);
});

test("resolveSwitchSession, resolveDeleteSession, and filterSessionsPure preserve invariants", () => {
  const e1 = createFreshSessionPure(intro, 1000);
  const p1 = makePopulated("sess_p1", "I2C Pullup", "check SDA SCL resistors");
  const p2 = makePopulated("sess_p2", "PWM Fan", "drive 25kHz fan");

  const switched = resolveSwitchSession([e1, p1, p2], p1.id);
  assert.ok(switched);
  assert.equal(switched.target.id, p1.id);
  assert.equal(switched.sessions.some((s) => s.id === e1.id), false);

  assert.equal(resolveSwitchSession([p1], "nope"), null);

  const delActive = resolveDeleteSession(
    [p1, p2],
    p1.id,
    p1.id,
    () => createFreshSessionPure(intro, 7000)
  );
  assert.equal(delActive.switchedActive, true);
  assert.equal(delActive.nextActiveId, p2.id);
  assert.equal(delActive.sessions.length, 1);

  const delLast = resolveDeleteSession(
    [p2],
    p2.id,
    p2.id,
    () => createFreshSessionPure(intro, 8000)
  );
  assert.equal(delLast.switchedActive, true);
  assert.equal(delLast.nextActiveId, "sess_8000");
  assert.equal(delLast.sessions.length, 1);

  const delOther = resolveDeleteSession(
    [p1, p2],
    p1.id,
    p2.id,
    () => createFreshSessionPure(intro, 9000)
  );
  assert.equal(delOther.switchedActive, false);
  assert.equal(delOther.nextActiveId, p1.id);

  assert.deepEqual(
    filterSessionsPure([e1, p1, p2], "25khz").map((s) => s.id),
    [p2.id]
  );
  assert.deepEqual(
    filterSessionsPure([e1, p1, p2], "i2c").map((s) => s.id),
    [p1.id]
  );
});

test("persistence round-trip and validation accept valid session arrays and reject malformed ones", () => {
  const sample = [makePopulated("sess_1", "Test", "hello")];
  const roundTripped = serializeSessionsRoundTrip(sample);
  assert.equal(isSessionArrayLike(roundTripped), true);
  assert.deepEqual(roundTripped, sample);
  assert.equal(isSessionArrayLike([{ id: 123, messages: [] }]), false);
  assert.equal(isSessionArrayLike([{ id: "ok", messages: "bad" }]), false);
  assert.equal(isSessionArrayLike(null), false);
});
