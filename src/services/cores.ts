import { invokeCommand } from "./ipc.ts";
import { isTauri } from "./utils.ts";

export interface BoardCoreInfo {
  id: string;
  name: string;
  installedVersion?: string | null;
  latestVersion?: string | null;
  isInstalled: boolean;
  maintainer?: string | null;
}

export interface CoreInstallProgressEvent {
  platformId: string;
  stage: string;
  message: string;
  progressPct: number;
}

export interface CoreEcosystemPreset {
  id: string;
  name: string;
  description: string;
  indexUrl?: string;
}

export const CORE_ECOSYSTEM_PRESETS: CoreEcosystemPreset[] = [
  {
    id: "arduino:avr",
    name: "Arduino AVR Boards",
    description: "Uno, Nano, Mega 2560, Leonardo",
  },
  {
    id: "esp32:esp32",
    name: "ESP32 (Espressif)",
    description: "ESP32, ESP32-S3, ESP32-C3, ESP32-C6",
    indexUrl:
      "https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json",
  },
  {
    id: "rp2040:rp2040",
    name: "Raspberry Pi Pico / RP2040",
    description: "Earle Philhower RP2040 / RP2350 core",
    indexUrl:
      "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json",
  },
  {
    id: "STMicroelectronics:stm32",
    name: "STM32duino",
    description: "STM32 F1 / F4 / H7 BluePill & Nucleo",
    indexUrl:
      "https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json",
  },
  {
    id: "teensy:avr",
    name: "Teensyduino",
    description: "Teensy 4.0, 4.1, 3.x",
    indexUrl: "https://www.pjrc.com/teensy/package_teensy_index.json",
  },
];

export async function listBoardCores(): Promise<BoardCoreInfo[]> {
  if (!isTauri()) {
    return CORE_ECOSYSTEM_PRESETS.map((p) => ({
      id: p.id,
      name: p.name,
      installedVersion: p.id === "arduino:avr" ? "1.8.6" : null,
      latestVersion: p.id === "arduino:avr" ? "1.8.6" : "latest",
      isInstalled: p.id === "arduino:avr",
      maintainer: "Fallback Mode",
    }));
  }
  return await invokeCommand<BoardCoreInfo[]>("list_board_cores");
}

export async function installOrUpdateCore(
  platformId: string,
  version?: string,
  sketchDir?: string,
  fqbn?: string,
  allowUpgrade = false
): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("install_or_update_core", {
    platformId,
    version: version || null,
    sketchDir: sketchDir || null,
    fqbn: fqbn || null,
    allowUpgrade,
  });
}

export async function cancelCoreInstall(): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand("cancel_core_install");
}

export async function manageAdditionalBoardUrls(
  action: "list" | "add" | "remove",
  url?: string
): Promise<string[]> {
  if (!isTauri()) return [];
  return await invokeCommand<string[]>("manage_additional_board_urls", {
    action,
    url: url || null,
  });
}

export interface ToolchainStatus {
  arduinoCliAvailable: boolean;
  arduinoCliPath: string;
  ccacheAvailable: boolean;
  clangdAvailable: boolean;
  installedCores: string[];
  starterLibrariesSeeded: boolean;
  airGappedMode: boolean;
  needsStarterCore: boolean;
  provisioningCore?: string | null;
}

export async function getToolchainStatus(): Promise<ToolchainStatus | null> {
  if (!isTauri()) return null;
  return await invokeCommand<ToolchainStatus>("get_toolchain_status");
}

export interface ToolchainBootstrapEvent {
  stage: string;
  coreId?: string | null;
  message: string;
}
