import test from "node:test";
import assert from "node:assert/strict";
import { setIpcAdapterForTests } from "../ipc.ts";
import {
  appendAgentTraceEvent,
  buildRepairContext,
  listAgentTraces,
  readAgentTrace,
} from "../ai.ts";

test("buildRepairContext returns the structured payload used to enrich repair prompts", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const invocations = [];
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command !== "build_repair_context") {
        throw new Error(`Unexpected command: ${command}`);
      }
      invocations.push(args);
      return {
        boardFqbn: args.fqbn,
        promptContext: "Resolved radio_manager.cpp:47 SX1278::begin(int, long, int, int, int)",
        report: {
          success: false,
          rawErrorCount: 1,
          rawWarningCount: 0,
          diagnostics: [
            {
              severity: "error",
              file: "radio_manager.cpp",
              line: 47,
              column: 21,
              message: "no matching function for call to 'SX1278::begin'",
            },
          ],
          summary: "1 error",
        },
        includes: [{ header: "RadioLib.h", resolvedLibrary: "RadioLib", version: "7.1.2" }],
        symbols: [
          {
            symbol: "SX1278::begin",
            library: "RadioLib",
            version: "7.1.2",
            header: "SX1278.h",
            absPath: "/tmp/lib/SX1278.h",
            line: 88,
            declaration: "int16_t begin(int16_t freq, int16_t bw, int16_t sf, int16_t cr);",
          },
        ],
        libraries: [{ name: "RadioLib", version: "7.1.2" }],
        contextPack: {
          tokenBudget: 1000,
          estimatedTokens: 120,
          includedSections: ["diagnostics", "source_ranges", "api_signatures"],
          dependentTypes: [{ name: "ConfigLoRa_t", header: "TypeDef.h", line: 1, definition: "struct ConfigLoRa_t { float freq; };" }],
          replacementHints: [{ className: "SX1278", removedSymbol: "setPacketReceivedAction", suggestions: [{ symbol: "setIrqAction", header: "SX127x.h", line: 4, declaration: "void setIrqAction(void (*func)(void));", score: 85 }] }],
        },
      };
    },
    listen: async () => () => {},
  });

  try {
    const ctx = await buildRepairContext(
      "/tmp/sketch",
      "esp32:esp32:esp32",
      "radio_manager.cpp:47:21: error: no matching function for call to 'SX1278::begin'",
      1000
    );
    assert.ok(ctx);
    assert.equal(ctx.report.diagnostics[0].file, "radio_manager.cpp");
    assert.equal(ctx.includes[0].resolvedLibrary, "RadioLib");
    assert.equal(ctx.symbols[0].symbol, "SX1278::begin");
    assert.equal(ctx.libraries[0].version, "7.1.2");
    assert.equal(ctx.contextPack?.tokenBudget, 1000);
    assert.equal(ctx.contextPack?.dependentTypes?.[0]?.name, "ConfigLoRa_t");
    assert.equal(ctx.contextPack?.replacementHints?.[0]?.suggestions?.[0]?.symbol, "setIrqAction");
    assert.equal(invocations.length, 1);
    assert.equal(invocations[0].fqbn, "esp32:esp32:esp32");
    assert.equal(invocations[0].maxTokens, 1000);
    assert.equal(invocations[0].rawLogs.includes("SX1278::begin"), true);

    assert.equal(await buildRepairContext("", null, "no sketch"), null);
    assert.equal(invocations.length, 1, "empty sketch dir must not hit the backend");
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test("appendAgentTraceEvent, listAgentTraces, and readAgentTrace gracefully no-op outside Tauri", async () => {
  const originalWindow = globalThis.window;
  delete globalThis.window;
  let invoked = false;
  setIpcAdapterForTests({
    invoke: async () => {
      invoked = true;
      return [];
    },
    listen: async () => () => {},
  });

  try {
    await appendAgentTraceEvent("/tmp/sketch", {
      runId: "run-1",
      timestampMs: Date.now(),
      step: 1,
      eventType: "tool_step",
      resultSummary: "read_file main.cpp",
    });
    const traces = await listAgentTraces("/tmp/sketch");
    const events = await readAgentTrace("/tmp/sketch", "run-1");
    assert.deepEqual(traces, []);
    assert.deepEqual(events, []);
    assert.equal(invoked, false);
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow !== undefined) globalThis.window = originalWindow;
  }
});
