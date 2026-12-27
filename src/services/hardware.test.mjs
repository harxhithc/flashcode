import test from "node:test";
import assert from "node:assert/strict";
import {
  arePortListsEqual,
  detectSerialPorts,
  mergeFreshUsbPorts,
  reconcilePortList,
} from "./hardware.ts";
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

test("mergeFreshUsbPorts preserves cached OTA targets while removing unplugged USB ports", () => {
  const usb0 = { port_name: "/dev/ttyUSB0", description: "CP2102" };
  const usb1 = { port_name: "/dev/ttyUSB1", description: "CH340" };
  const ota = {
    port_name: "ota://192.168.1.50:3232",
    description: "esp-cam (192.168.1.50:3232)",
    isOta: true,
    hostname: "esp-cam",
    ipAddress: "192.168.1.50",
    otaPort: 3232,
  };

  const afterUnplug = mergeFreshUsbPorts([usb0, ota], []);
  assert.deepEqual(afterUnplug, [ota]);

  const afterSwap = mergeFreshUsbPorts([usb0, ota], [usb1]);
  assert.deepEqual(afterSwap, [usb1, ota]);
});

test("reconcilePortList handles real-time plug, unplug, saved fallback, and unchanged lists", () => {
  const usb0 = { port_name: "/dev/ttyUSB0", description: "ESP32-CAM" };
  const usb1 = { port_name: "/dev/ttyUSB1", description: "Nano" };
  const ota = { port_name: "ota://192.168.1.50:3232", description: "OTA", isOta: true };

  // Unplug sole ESP32-CAM -> clears selection immediately.
  const unplugged = reconcilePortList([usb0], [], usb0, "/dev/ttyUSB0");
  assert.equal(unplugged.changed, true);
  assert.equal(unplugged.nextSelected, null);
  assert.deepEqual(unplugged.removed, [usb0]);
  assert.deepEqual(unplugged.added, []);

  // Re-plugging ESP32-CAM auto-selects it.
  const replugged = reconcilePortList([], [usb0], null, "/dev/ttyUSB0");
  assert.equal(replugged.changed, true);
  assert.deepEqual(replugged.nextSelected, usb0);
  assert.deepEqual(replugged.added, [usb0]);

  // Adding an OTA entry while USB is selected preserves USB selection.
  const otaAdded = reconcilePortList([usb0], [usb0, ota], usb0, "/dev/ttyUSB0");
  assert.equal(otaAdded.changed, true);
  assert.deepEqual(otaAdded.nextSelected, usb0);

  // Removing active port falls back to saved port when available, else first remaining.
  const fallbackSaved = reconcilePortList([usb0, usb1], [usb1], usb0, "/dev/ttyUSB1");
  assert.deepEqual(fallbackSaved.nextSelected, usb1);

  const unchanged = reconcilePortList([usb0, usb1], [usb1, usb0], usb0, "/dev/ttyUSB0");
  assert.equal(unchanged.changed, false);
  assert.deepEqual(unchanged.nextSelected, usb0);
});
