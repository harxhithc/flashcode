// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_AGENT_TOOL_NAMES } from "./agent/toolPolicy.ts";
import { formatStepTitle } from "./agent/formatting.ts";
import {
  INTRO_MESSAGE,
  createFreshChatSession,
  dedupeEmptySessions,
  getSavedHistorySessions,
  isSessionEmpty,
} from "../components/ai/types.ts";

const COMPONENTS = new URL("../components/ai/", import.meta.url);

function componentSource(file) {
  return readFileSync(new URL(file, COMPONENTS), "utf8");
}

test("agent UI renders one-line activity only, never tool arguments or traces", () => {
  const forbidden = ["outputPreview", "argsSummary", "JSON.stringify", "step().args"];
  for (const file of ["AgentStepTimeline.tsx", "AIChatMessageItem.tsx"]) {
    const source = componentSource(file);
    for (const token of forbidden) {
      assert.ok(
        !source.includes(token),
        `${file} must not render agent internals ('${token}')`
      );
    }
  }
  const timelineSource = componentSource("AgentStepTimeline.tsx");
  assert.ok(
    timelineSource.includes("statusNotice"),
    "AgentStepTimeline must render retry/stream statusNotice on its single activity line"
  );
  assert.ok(
    timelineSource.includes("!props.isStreaming") &&
      timelineSource.includes("aria-expanded") &&
      timelineSource.includes("createSignal(false)"),
    "AgentStepTimeline must support collapsible post-run step inspection when !props.isStreaming"
  );
  assert.ok(
    timelineSource.includes("step.title") &&
      timelineSource.includes("step.elapsedMs") &&
      timelineSource.includes("tokenUsage"),
    "AgentStepTimeline completed step list must display step title, elapsed time, and optional tokenUsage"
  );
});

test("formatStepTitle never echoes non-path tool arguments", () => {
  const secret = "SENTINEL_SECRET_7f3a";
  const args = {
    query: secret,
    symbol: secret,
    pattern: secret,
    class_name: secret,
    library: secret,
    old_text: secret,
    new_text: secret,
    content: secret,
    message: secret,
    diff: secret,
    edits: secret,
  };
  for (const tool of ALL_AGENT_TOOL_NAMES) {
    for (const status of ["running", "success", "failed", "awaiting_approval"]) {
      const title = formatStepTitle(tool, args, status, {});
      assert.ok(
        !title.includes(secret),
        `${tool} (${status}) leaked a raw argument: '${title}'`
      );
    }
  }
});

test("dedupeEmptySessions collapses duplicate empty New Chat sessions and preserves populated chats", () => {
  const empty1 = createFreshChatSession(1000);
  const empty2 = createFreshChatSession(2000);
  const populated = {
    id: "sess_populated",
    title: "LED Blink",
    createdAt: 1500,
    updatedAt: 1600,
    messages: [
      INTRO_MESSAGE,
      { id: "u1", role: "user", text: "blink led" },
    ],
  };

  assert.equal(isSessionEmpty(empty1), true);
  assert.equal(isSessionEmpty(populated), false);

  const deduped = dedupeEmptySessions([empty1, empty2, populated], empty2.id);
  assert.equal(deduped.sessions.length, 2);
  assert.equal(deduped.activeId, empty2.id);
  assert.ok(deduped.sessions.some((s) => s.id === "sess_populated"));
  assert.equal(deduped.sessions.filter((s) => isSessionEmpty(s)).length, 1);

  const onlyEmpty = dedupeEmptySessions([empty1, empty2], empty1.id);
  assert.equal(onlyEmpty.sessions.length, 1);
  assert.equal(onlyEmpty.activeId, empty1.id);

  assert.deepEqual(
    getSavedHistorySessions([empty1, populated]).map((s) => s.id),
    ["sess_populated"]
  );
  assert.deepEqual(getSavedHistorySessions([empty1]), []);
});

test("AIChatInput gates thinking toggle on supportsThinkingToggle and AIChatMessageItem shows autoSwitchedFrom on errors", () => {
  const inputSource = componentSource("AIChatInput.tsx");
  assert.ok(
    inputSource.includes("<Show when={props.supportsThinkingToggle}>"),
    "AIChatInput must only display thinking toggle when supportsThinkingToggle is true"
  );
  const msgSource = componentSource("AIChatMessageItem.tsx");
  const errIdx = msgSource.indexOf("if (errNotice.isError)");
  const switchFnIdx = msgSource.indexOf("renderAutoSwitchNotice()");
  assert.ok(
    errIdx > 0 && switchFnIdx > 0 && switchFnIdx < errIdx + 400,
    "AIChatMessageItem must render auto-switch notice inside error cards as well"
  );
});
