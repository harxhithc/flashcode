import test from "node:test";
import assert from "node:assert/strict";
import {
  discoverOtaDevices,
  extractOtaIp,
  getHasOtaPassword,
  isOtaPort,
  mergePortTargets,
} from "./ota.ts";

test("isOtaPort and extractOtaIp parse ota:// targets cleanly", () => {
  assert.equal(isOtaPort("ota://192.168.1.42:3232"), true);
  assert.equal(isOtaPort("/dev/ttyUSB0"), false);
  assert.equal(isOtaPort(null), false);

  assert.equal(extractOtaIp("ota://192.168.1.42:3232"), "192.168.1.42");
  assert.equal(extractOtaIp("ota://10.0.0.5"), "10.0.0.5");
  assert.equal(extractOtaIp("ota://[fe80::1]:8266"), "fe80::1");
});

test("mergePortTargets combines USB serial ports and OTA devices without duplicates", () => {
  const usb = [{ port_name: "/dev/ttyUSB0", description: "CP2102 USB to UART" }];
  const ota = [
    {
      id: "ota://192.168.1.88:3232",
      hostname: "esp32-garage",
      ipAddress: "192.168.1.88",
      port: 3232,
      board: "esp32",
      authRequired: true,
      tcpCheck: true,
      lastSeenEpoch: 1700000000,
    },
  ];

  const merged = mergePortTargets(usb, ota);
  assert.equal(merged.length, 2);
  assert.equal(merged[0]?.port_name, "/dev/ttyUSB0");
  assert.equal(merged[1]?.port_name, "ota://192.168.1.88:3232");
  assert.equal(merged[1]?.isOta, true);
  assert.equal(merged[1]?.authRequired, true);
  assert.equal(merged[1]?.boardHint, "esp32");
});

test("OTA service wrappers degrade gracefully outside Tauri runtime", async () => {
  const devices = await discoverOtaDevices();
  assert.deepEqual(devices, []);
  const hasPwd = await getHasOtaPassword("192.168.1.88");
  assert.equal(hasPwd, false);
});
