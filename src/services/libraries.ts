import { invokeCommand } from "./ipc.ts";
import { getErrorMessage, isTauri, safeFetchJson } from "./utils.ts";
import { logger } from "./logger.ts";

export interface MissingLibraryInfo {
  header: string;
  suggested_library: string;
  description: string;
  auto_installable?: boolean;
}

export interface ArduinoLibrary {
  name: string;
  author: string;
  maintainer?: string;
  sentence: string;
  paragraph?: string;
  website?: string;
  category: string;
  latest_version: string;
  available_versions: string[];
  is_installed: boolean;
  has_update?: boolean;
  installed_version?: string | null;
  install_dir?: string;
}

export interface LibrarySearchResult {
  libraries: ArduinoLibrary[];
  total: number;
  has_more?: boolean;
  offset?: number;
  catalog_available?: boolean;
}

export interface LibraryMutationResult {
  success: boolean;
  target?: string;
  stdout?: string;
  stderr?: string;
}

export async function scanMissingLibraries(
  code: string,
  localFiles?: string[],
  signal?: AbortSignal,
  extraCodes?: string[],
  sketchDir?: string
): Promise<MissingLibraryInfo[]> {
  if (isTauri()) {
    try {
      return await invokeCommand<MissingLibraryInfo[]>("scan_missing_libraries", {
        code,
        localFiles: localFiles ?? null,
        extraCodes: extraCodes && extraCodes.length > 0 ? extraCodes : null,
        sketchDir: sketchDir && sketchDir.trim() ? sketchDir.trim() : null,
      });
    } catch (e) {
      logger.warn("libraries", "scanMissingLibraries invoke failed", e);
      return [];
    }
  }

  try {
    const res = await fetch("/api/libs/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        local_files: localFiles,
        extra_codes: extraCodes && extraCodes.length > 0 ? extraCodes : undefined,
        sketch_dir: sketchDir && sketchDir.trim() ? sketchDir.trim() : undefined,
      }),
      ...(signal ? { signal } : {}),
    });
    const data = await safeFetchJson<MissingLibraryInfo[]>(res);
    if (data) return data;
  } catch {
    // Non-fatal in preview mode
  }
  return [];
}

export async function searchLibraries(
  query: string = "",
  category: string = "All",
  installedOnly: boolean = false,
  signal?: AbortSignal,
  forceRefresh: boolean = false,
  offset: number = 0,
  limit: number = 10
): Promise<LibrarySearchResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<LibrarySearchResult>("search_libraries", {
        query,
        category,
        installedOnly,
        forceRefresh,
        offset,
        limit,
      });
    } catch (e) {
      logger.warn("libraries", "searchLibraries invoke failed", e);
      return { libraries: [], total: 0, has_more: false, offset };
    }
  }

  try {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (category && category !== "All") params.set("category", category);
    if (installedOnly) params.set("installedOnly", "true");
    params.set("offset", String(offset));
    params.set("limit", String(limit));

    const res = await fetch(`/api/libs/search?${params.toString()}`, {
      ...(signal ? { signal } : {}),
    });
    const data = await safeFetchJson<LibrarySearchResult>(res);
    if (data) return data;
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError")) {
      logger.warn("libraries", "searchLibraries preview request failed", e);
    }
  }
  return { libraries: [], total: 0, has_more: false, offset };
}

export async function getInstalledLibraries(signal?: AbortSignal): Promise<ArduinoLibrary[]> {
  if (isTauri()) {
    try {
      return await invokeCommand<ArduinoLibrary[]>("get_installed_libraries_detailed");
    } catch (e) {
      logger.warn("libraries", "getInstalledLibraries invoke failed", e);
      return [];
    }
  }

  try {
    const res = await fetch("/api/libs/installed", { ...(signal ? { signal } : {}) });
    const data = await safeFetchJson<{ libraries?: ArduinoLibrary[] }>(res);
    if (data && data.libraries) {
      return data.libraries;
    }
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError")) {
      logger.warn("libraries", "getInstalledLibraries preview request failed", e);
    }
  }
  return [];
}

export async function installLibrary(
  libraryName: string,
  version?: string
): Promise<LibraryMutationResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<LibraryMutationResult>("install_library", {
        libraryName,
        version: version ?? null,
      });
    } catch (e: unknown) {
      return { success: false, stderr: getErrorMessage(e) };
    }
  }

  return { success: false, stderr: "Library installation unavailable in offline mode" };
}

export async function uninstallLibrary(libraryName: string): Promise<LibraryMutationResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<LibraryMutationResult>("uninstall_library", { libraryName });
    } catch (e: unknown) {
      return { success: false, stderr: getErrorMessage(e) };
    }
  }

  return { success: false, stderr: "Library uninstallation unavailable in offline mode" };
}

export async function installLibraryZip(zipPath: string): Promise<LibraryMutationResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<LibraryMutationResult>("install_library_zip", { zipPath });
    } catch (e: unknown) {
      return { success: false, stderr: getErrorMessage(e) };
    }
  }

  return { success: false, stderr: "ZIP installation unavailable in offline mode" };
}

export async function installLibraryGit(
  gitUrl: string,
  version?: string
): Promise<LibraryMutationResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<LibraryMutationResult>("install_library_git", {
        gitUrl,
        version: version ?? null,
      });
    } catch (e: unknown) {
      return { success: false, stderr: getErrorMessage(e) };
    }
  }

  return { success: false, stderr: "Git installation unavailable in offline mode" };
}
