import { invokeCommand } from "./ipc.ts";
import { isTauri } from "./utils.ts";
import { logger } from "./logger.ts";

export interface UninstallManifest {
  installType: string;
  executablePath: string;
  uninstallerPath?: string;
  isDebPackage: boolean;
  debPackages: string[];
  isDevBuild: boolean;
  targetPaths: string[];
  optionalToolchainPaths: string[];
  keyringEntries: string[];
  protectedPaths: string[];
}

export interface PerformUninstallOptions {
  removeArduinoToolchain?: boolean;
  extraSecretKeys?: string[];
}

export interface UpdaterCapabilities {
  os: string;
  arch: string;
  bundleType: "appimage" | "deb" | "nsis" | "app" | "portable" | "standalone" | string;
  requiresElevation: boolean;
  supportsSilentExitInstall: boolean;
  isDevBuild: boolean;
}

export async function getUpdaterCapabilities(): Promise<UpdaterCapabilities | null> {
  if (!isTauri()) return null;
  try {
    return await invokeCommand<UpdaterCapabilities>("get_updater_capabilities");
  } catch (e) {
    logger.warn("system", "Failed to inspect updater capabilities", e);
    return null;
  }
}

export async function getUninstallManifest(): Promise<UninstallManifest | null> {
  if (!isTauri()) return null;
  try {
    return await invokeCommand<UninstallManifest>("get_uninstall_manifest");
  } catch (e) {
    logger.warn("system", "Failed to inspect uninstall manifest", e);
    return null;
  }
}

export async function performFullUninstall(options: PerformUninstallOptions = {}): Promise<void> {
  if (!isTauri()) {
    throw new Error("In-app uninstall is only available in the desktop application.");
  }
  await invokeCommand("perform_full_uninstall", {
    options: {
      removeArduinoToolchain: Boolean(options.removeArduinoToolchain),
      extraSecretKeys: options.extraSecretKeys ?? [],
    },
  });
}
