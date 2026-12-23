import test from "node:test";
import assert from "node:assert/strict";
import { arePortListsEqual, detectSerialPorts } from "./hardware.ts";
import { setIpcAdapterForTests } from "./ipc.ts";

function restoreWindow(original) {
  if (original === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = original;
  }
}

test("arePortListsEqual ignores ordering and detects port metadata changes", () => {
  const usb0 = { port_name: "/dev/ttyUSB0", description: "CP2102 USB" };
  const acm0 = { port_name: "/dev/ttyACM0", description: "Arduino Uno" };
  assert.equal(arePortListsEqual([], []), true);
  assert.equal(arePortListsEqual([usb0, acm0], [{ ...acm0 }, { ...usb0 }]), true);
  assert.equal(arePortListsEqual([usb0], [usb0, acm0]), false);
  assert.equal(
    arePortListsEqual([usb0], [{ ...usb0, description: "Changed" }]),
    false
  );
  assert.equal(
    arePortListsEqual(
      [{ port_name: "ota://192.168.1.5:3232", description: "ESP", isOta: true, authRequired: false }],
      [{ port_name: "ota://192.168.1.5:3232", description: "ESP", isOta: true, authRequired: true }]
    ),
    false
  );
});

test("detectSerialPorts passes forceRefresh=false on startup scans and true when forced", async () => {
  const original = globalThis.window;
  const calls = [];
  try {
    globalThis.window = { __TAURI_INTERNALS__: {} };
    setIpcAdapterForTests({
      invoke: async (command, args) => {
        calls.push({ command, args });
        if (command === "detect_serial_ports") {
          return [{ port_name: "/dev/ttyUSB0", description: "CP2102" }];
        }
        if (command === "discover_ota_devices") {
          return [
            {
              id: "ota://192.168.1.42:3232",
              hostname: "esp-lab",
              ipAddress: "192.168.1.42",
              port: 3232,
              board: "esp32",
              authRequired: false,
              tcpCheck: true,
              lastSeenEpoch: 1700000000,
            },
          ];
        }
        return null;
      },
      listen: async () => () => {},
    });

    const passive = await detectSerialPorts(undefined, false);
    assert.equal(passive.length, 2);
    assert.deepEqual(
      calls.find((c) => c.command === "discover_ota_devices"),
      { command: "discover_ota_devices", args: { forceRefresh: false } }
    );

    calls.length = 0;
    await detectSerialPorts(undefined, true);
    assert.deepEqual(
      calls.find((c) => c.command === "discover_ota_devices"),
      { command: "discover_ota_devices", args: { forceRefresh: true } }
    );
  } finally {
    setIpcAdapterForTests(null);
    restoreWindow(original);
  }
});
