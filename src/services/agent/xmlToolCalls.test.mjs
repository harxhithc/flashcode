// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import test from "node:test";
import assert from "node:assert/strict";
import { extractInlineXmlToolCalls } from "./xmlToolCalls.ts";
import { formatStepTitle, summarizeToolArgs } from "./formatting.ts";

test("query_attachment_chunks step title stays high-signal without echoing raw arguments", () => {
  const title = formatStepTitle("query_attachment_chunks", { query: "I2C timing" }, "running");
  assert.equal(title, "Searching attached datasheet");
  assert.ok(!title.includes("I2C timing"));
});

test("get_compile_diagnostics XML fallback and step title work cleanly", () => {
  const calls = extractInlineXmlToolCalls(
    '<flash_action type="get_compile_diagnostics" max_diagnostics="5" />',
    1
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "get_compile_diagnostics");
  assert.deepEqual(calls[0].arguments, { max_diagnostics: 5 });
  assert.equal(
    formatStepTitle("get_compile_diagnostics", {}, "success"),
    "Inspecting structured compiler diagnostics"
  );
});

test("apply_patch XML fallback, formatStepTitle, and summarizeToolArgs skip patch body", () => {
  const xml = `<flash_action type="apply_patch" path="blink.ino" summary="Fix delay">--- a/blink.ino
+++ b/blink.ino
@@ -1 +1 @@
-delay(100);
+delay(500);
</flash_action>`;
  const calls = extractInlineXmlToolCalls(xml, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "apply_patch");
  assert.equal(calls[0].arguments.path, "blink.ino");
  assert.equal(calls[0].arguments.summary, "Fix delay");
  assert.ok(String(calls[0].arguments.patch).includes("+delay(500);"));

  assert.equal(
    formatStepTitle("apply_patch", { path: "blink.ino" }, "running"),
    "Patching blink.ino"
  );
  assert.equal(
    formatStepTitle("apply_patch", { path: "blink.ino" }, "success", { applied: true }),
    "Patched blink.ino"
  );
  assert.equal(
    formatStepTitle("apply_patch", { path: "blink.ino" }, "success", { applied: false }),
    "Staged patch for blink.ino"
  );

  const argSummary = summarizeToolArgs(calls[0].arguments);
  assert.ok(argSummary.includes("path: blink.ino"));
  assert.ok(argSummary.includes("summary: Fix delay"));
  assert.ok(!argSummary.includes("delay(500)"));
});
