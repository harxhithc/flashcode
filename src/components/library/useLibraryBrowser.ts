import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import {
  type ArduinoLibrary,
  getInstalledLibraries,
  installLibrary,
  installLibraryGit,
  installLibraryZip,
  searchLibraries,
  uninstallLibrary,
} from "../../services/libraries";
import { getErrorMessage } from "../../services/utils";

export const LIBRARY_CATEGORIES = [
  "All",
  "Communication",
  "Data Processing",
  "Data Storage",
  "Device Control",
  "Display",
  "Sensors",
  "Signal Input/Output",
  "Timing",
  "Other",
  "Uncategorized",
] as const;

export function normalizeVersionKey(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim().replace(/^v/i, "");
  if (!trimmed) return "";
  const [core = "", suffix = ""] = trimmed.split(/[-+]/, 2);
  const parts = core.split(".");
  if (parts.every((p) => /^\d+$/.test(p))) {
    while (parts.length > 1 && parts[parts.length - 1] === "0") {
      parts.pop();
    }
    return suffix ? `${parts.join(".")}-${suffix}` : parts.join(".");
  }
  return trimmed.toLowerCase();
}

export function resolveMatchingVersion(
  target: string | null | undefined,
  options: string[]
): string | null {
  if (!target) return null;
  if (options.includes(target)) return target;
  const targetKey = normalizeVersionKey(target);
  if (!targetKey) return null;
  return options.find((opt) => normalizeVersionKey(opt) === targetKey) ?? null;
}

export interface UseLibraryBrowserOptions {
  isOpen: Accessor<boolean>;
  initialQuery: Accessor<string | undefined>;
  onLog: Accessor<((message: string) => void) | undefined>;
  onLibraryChanged: Accessor<(() => void) | undefined>;
}

const PAGE_SIZE = 25;

/**
 * Owns library catalog search, pagination, installed list refresh,
 * version selection, and install/uninstall/manual-install workflows.
 */
export function useLibraryBrowser(options: UseLibraryBrowserOptions) {
  const [activeTab, setActiveTab] = createSignal<"browse" | "manual">("browse");
  const [searchQuery, setSearchQuery] = createSignal("");
  const [selectedCategory, setSelectedCategory] = createSignal("All");
  const [filterInstalledOnly, setFilterInstalledOnly] = createSignal(false);

  const [libraries, setLibraries] = createSignal<ArduinoLibrary[]>([]);
  const [installedLibraries, setInstalledLibraries] = createSignal<ArduinoLibrary[]>([]);
  const [isLoading, setIsLoading] = createSignal(false);
  const [isLoadingMore, setIsLoadingMore] = createSignal(false);
  const [hasMore, setHasMore] = createSignal(false);
  const [totalCount, setTotalCount] = createSignal(0);
  const [catalogAvailable, setCatalogAvailable] = createSignal(true);
  const [busyLibName, setBusyLibName] = createSignal<string | null>(null);
  const [selectedVersions, setSelectedVersions] = createSignal<Record<string, string>>({});
  const [statusNotice, setStatusNotice] = createSignal<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [manualName, setManualName] = createSignal("");
  const [manualZipPath, setManualZipPath] = createSignal("");
  const [manualGitUrl, setManualGitUrl] = createSignal("");
  const [isManualBusy, setIsManualBusy] = createSignal(false);

  let searchRequestId = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  onCleanup(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
  });

  const refreshInstalled = async () => {
    try {
      setInstalledLibraries(await getInstalledLibraries());
    } catch {
      // Non-fatal
    }
  };

  const doSearch = async (
    query: string,
    category: string,
    installedOnly: boolean,
    forceRefresh = false,
    append = false
  ) => {
    if (append && (isLoading() || isLoadingMore())) return;
    const requestId = append ? searchRequestId : ++searchRequestId;
    const offset = append ? libraries().length : 0;
    if (append) setIsLoadingMore(true);
    else setIsLoading(true);

    try {
      const res = await searchLibraries(
        query,
        category,
        installedOnly,
        undefined,
        forceRefresh,
        offset,
        PAGE_SIZE
      );
      if (requestId !== searchRequestId) return;
      if (append) setLibraries((prev) => [...prev, ...res.libraries]);
      else setLibraries(res.libraries);
      setTotalCount(res.total);
      setHasMore(Boolean(res.has_more));
      setCatalogAvailable(res.catalog_available ?? true);
    } catch (e) {
      if (requestId !== searchRequestId) return;
      setStatusNotice({ type: "error", text: getErrorMessage(e) });
    } finally {
      if (requestId === searchRequestId) {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    }
  };

  const clearDebounce = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const triggerDebouncedSearch = () => {
    clearDebounce();
    debounceTimer = setTimeout(() => {
      void doSearch(searchQuery(), selectedCategory(), filterInstalledOnly());
    }, 180);
  };

  createEffect(() => {
    const seed = options.initialQuery()?.trim();
    if (options.isOpen()) {
      untrack(() => {
        if (seed) {
          setActiveTab("browse");
          setFilterInstalledOnly(false);
          setSelectedCategory("All");
          setSearchQuery(seed);
          if (installedLibraries().length === 0) void refreshInstalled();
          void doSearch(seed, "All", false);
          return;
        }
        if (installedLibraries().length === 0) void refreshInstalled();
        void doSearch(searchQuery(), selectedCategory(), filterInstalledOnly());
      });
    }
  });

  const handleInstall = async (lib: ArduinoLibrary) => {
    const ver = selectedVersions()[lib.name] || lib.latest_version || "";
    setBusyLibName(lib.name);
    setStatusNotice({ type: "success", text: `Installing ${lib.name}...` });
    options.onLog()?.(`[Library Manager] Installing ${lib.name}${ver ? ` ${ver}` : ""}...`);
    try {
      const res = await installLibrary(lib.name, ver);
      if (res.success) {
        const installedName = res.target || lib.name;
        setStatusNotice({ type: "success", text: `Installed ${installedName}` });
        options.onLog()?.(`[Library Manager] Installed ${installedName}`);
        await refreshInstalled();
        await doSearch(searchQuery(), selectedCategory(), filterInstalledOnly());
        options.onLibraryChanged()?.();
      } else {
        const errMsg = res.stderr || "Install failed";
        setStatusNotice({ type: "error", text: errMsg });
        options.onLog()?.(`[Library Manager Error] Could not install "${lib.name}": ${errMsg}`);
      }
    } catch (e) {
      const errMsg = getErrorMessage(e);
      setStatusNotice({ type: "error", text: errMsg });
      options.onLog()?.(`[Library Manager Error] ${errMsg}`);
    } finally {
      setBusyLibName(null);
    }
  };

  const handleUninstall = async (lib: ArduinoLibrary) => {
    setBusyLibName(lib.name);
    options.onLog()?.(`[Library Manager] Removing ${lib.name}...`);
    try {
      const res = await uninstallLibrary(lib.name);
      if (res.success) {
        setStatusNotice({ type: "success", text: `Removed ${lib.name}` });
        options.onLog()?.(`[Library Manager] Removed ${lib.name}`);
        await refreshInstalled();
        await doSearch(searchQuery(), selectedCategory(), filterInstalledOnly());
        options.onLibraryChanged()?.();
      } else {
        const errMsg = res.stderr || "Uninstall failed";
        setStatusNotice({ type: "error", text: errMsg });
        options.onLog()?.(`[Library Manager Error] Could not remove "${lib.name}": ${errMsg}`);
      }
    } catch (e) {
      const errMsg = getErrorMessage(e);
      setStatusNotice({ type: "error", text: errMsg });
      options.onLog()?.(`[Library Manager Error] ${errMsg}`);
    } finally {
      setBusyLibName(null);
    }
  };

  const handleManualAction = async (kind: "name" | "zip" | "git", e: Event) => {
    e.preventDefault();
    const targetInput =
      kind === "name"
        ? manualName().trim()
        : kind === "zip"
          ? manualZipPath().trim()
          : manualGitUrl().trim();
    if (!targetInput) return;
    setIsManualBusy(true);
    options.onLog()?.(`[Library Manager] Installing "${targetInput}"...`);
    try {
      const res =
        kind === "name"
          ? await installLibrary(targetInput, "")
          : kind === "zip"
            ? await installLibraryZip(targetInput)
            : await installLibraryGit(targetInput, "");
      if (res.success) {
        const installedTarget = res.target || targetInput;
        setStatusNotice({ type: "success", text: `Installed ${installedTarget}` });
        options.onLog()?.(`[Library Manager] Successfully installed ${installedTarget}`);
        if (kind === "name") setManualName("");
        if (kind === "zip") setManualZipPath("");
        if (kind === "git") setManualGitUrl("");
        await refreshInstalled();
        await doSearch(searchQuery(), selectedCategory(), filterInstalledOnly());
        options.onLibraryChanged()?.();
      } else {
        const errMsg = res.stderr || "Manual install failed";
        setStatusNotice({ type: "error", text: errMsg });
        options.onLog()?.(`[Library Manager Error] Could not install "${targetInput}": ${errMsg}`);
      }
    } catch (err) {
      const errMsg = getErrorMessage(err);
      setStatusNotice({ type: "error", text: errMsg });
      options.onLog()?.(`[Library Manager Error] ${errMsg}`);
    } finally {
      setIsManualBusy(false);
    }
  };

  return {
    activeTab,
    setActiveTab,
    searchQuery,
    setSearchQuery,
    selectedCategory,
    setSelectedCategory,
    filterInstalledOnly,
    setFilterInstalledOnly,
    libraries,
    installedLibraries,
    isLoading,
    isLoadingMore,
    hasMore,
    totalCount,
    catalogAvailable,
    busyLibName,
    selectedVersions,
    setSelectedVersions,
    statusNotice,
    setStatusNotice,
    manualName,
    setManualName,
    manualZipPath,
    setManualZipPath,
    manualGitUrl,
    setManualGitUrl,
    isManualBusy,
    refreshInstalled,
    doSearch,
    clearDebounce,
    triggerDebouncedSearch,
    handleInstall,
    handleUninstall,
    handleManualAction,
  };
}
