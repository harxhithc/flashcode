import test from "node:test";
import assert from "node:assert/strict";
import { scanMissingLibraries, installLibrary } from "./libraries.ts";
import { setIpcAdapterForTests } from "./ipc.ts";

function setTauriWindow(enabled) {
  if (enabled) {
    globalThis.window = { __TAURI_INTERNALS__: {} };
  } else {
    delete globalThis.window;
  }
}

test("scanMissingLibraries forwards multi-file extraCodes and sketchDir over Tauri IPC", async () => {
  const originalWindow = globalThis.window;
  const calls = [];
  try {
    setTauriWindow(true);
    setIpcAdapterForTests({
      invoke: async (command, args) => {
        calls.push({ command, args });
        return [
          {
            header: "TinyGPS++.h",
            suggested_library: "TinyGPSPlus",
            description: "NMEA GPS sentence parser",
            auto_installable: true,
          },
        ];
      },
      listen: async () => () => {},
    });

    const missing = await scanMissingLibraries(
      "#include \"gps_manager.h\"",
      ["lora_spotter.ino", "gps_manager.h"],
      undefined,
      ["#include <TinyGPS++.h>"],
      "/tmp/lora_spotter"
    );

    assert.equal(missing.length, 1);
    assert.equal(missing[0].suggested_library, "TinyGPSPlus");
    assert.equal(missing[0].auto_installable, true);
    assert.deepEqual(calls, [
      {
        command: "scan_missing_libraries",
        args: {
          code: "#include \"gps_manager.h\"",
          localFiles: ["lora_spotter.ino", "gps_manager.h"],
          extraCodes: ["#include <TinyGPS++.h>"],
          sketchDir: "/tmp/lora_spotter",
        },
      },
    ]);
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});

test("installLibrary forwards libraryName and optional version over Tauri IPC", async () => {
  const originalWindow = globalThis.window;
  const calls = [];
  try {
    setTauriWindow(true);
    setIpcAdapterForTests({
      invoke: async (command, args) => {
        calls.push({ command, args });
        return { success: true, target: "TinyGPSPlus" };
      },
      listen: async () => () => {},
    });

    const res = await installLibrary("TinyGPS++");
    assert.equal(res.success, true);
    assert.equal(res.target, "TinyGPSPlus");
    assert.deepEqual(calls, [
      {
        command: "install_library",
        args: {
          libraryName: "TinyGPS++",
          version: null,
        },
      },
    ]);
  } finally {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});

test("selectInstallCandidates deduplicates suggested libraries and filters auto-installable", async () => {
  const { selectInstallCandidates } = await import("./dependencyQueue.ts");
  const missing = [
    { header: "WiFiManager.h", suggested_library: "WiFiManager", description: "", auto_installable: true },
    { header: "strings_en.h", suggested_library: "wifimanager", description: "", auto_installable: true },
    { header: "Custom.h", suggested_library: "CustomLib", description: "", auto_installable: false },
    { header: "ArduinoJson.h", suggested_library: "ArduinoJson", description: "", auto_installable: true },
  ];

  const autoOnly = selectInstallCandidates(missing, true);
  assert.deepEqual(
    autoOnly.map((m) => m.suggested_library),
    ["WiFiManager", "ArduinoJson"]
  );

  const allManual = selectInstallCandidates(missing, false);
  assert.deepEqual(
    allManual.map((m) => m.suggested_library),
    ["WiFiManager", "CustomLib", "ArduinoJson"]
  );
});

test("DependencyRetryTracker enforces cooldown and retry cap instead of permanent lockout", async () => {
  const { DependencyRetryTracker, AUTO_INSTALL_COOLDOWN_MS } = await import("./dependencyQueue.ts");
  const tracker = new DependencyRetryTracker();
  tracker.resetIfSketchChanged("/tmp/sketchA");

  assert.equal(tracker.canAttemptAutoInstall("ArduinoJson", 1000), true);
  tracker.recordFailure("ArduinoJson", 1000);
  assert.equal(tracker.canAttemptAutoInstall("ArduinoJson", 2000), false);
  assert.equal(
    tracker.canAttemptAutoInstall("ArduinoJson", 1000 + AUTO_INSTALL_COOLDOWN_MS),
    true
  );

  tracker.recordFailure("ArduinoJson", 1000 + AUTO_INSTALL_COOLDOWN_MS);
  assert.equal(
    tracker.canAttemptAutoInstall("ArduinoJson", 1000 + AUTO_INSTALL_COOLDOWN_MS * 10),
    false
  );

  tracker.resetIfSketchChanged("/tmp/sketchB");
  assert.equal(tracker.canAttemptAutoInstall("ArduinoJson", 1000), true);
});

test("runLibraryInstallBatch installs multiple libraries sequentially with progress", async () => {
  const { DependencyRetryTracker, runLibraryInstallBatch } = await import("./dependencyQueue.ts");
  const tracker = new DependencyRetryTracker();
  const events = [];
  const items = [
    { header: "ArduinoJson.h", suggested_library: "ArduinoJson", description: "", auto_installable: true },
    { header: "PubSubClient.h", suggested_library: "PubSubClient", description: "", auto_installable: true },
  ];

  const installedCount = await runLibraryInstallBatch(items, tracker, {
    install: async (name) => {
      events.push(`install:${name}`);
      return { success: true, target: name };
    },
    onProgress: (p) => {
      events.push(p ? `progress:${p.index}/${p.total}:${p.library}` : "progress:done");
    },
  });

  assert.equal(installedCount, 2);
  assert.deepEqual(events, [
    "progress:1/2:ArduinoJson",
    "install:ArduinoJson",
    "progress:2/2:PubSubClient",
    "install:PubSubClient",
    "progress:done",
  ]);
});
