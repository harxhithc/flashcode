import { createSignal, onMount, onCleanup } from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ActiveTab } from "../components/Sidebar";
import { refreshGovernancePolicy } from "../services/policy";
import { initAutoUpdateSchedule, handleWindowCloseForUpdate } from "../services/update/lifecycle";
import { getBaseName } from "../services/pathUtils.ts";
import { isTauri } from "../services/utils";
import { logger } from "../services/logger.ts";
import { endPerfTimer, startPerfTimer } from "../services/perfTrace.ts";
import {
  SETTINGS_KEYS,
  getNumberSetting,
  getStringSetting,
  setBooleanSetting,
  setStringSetting,
} from "../services/settingsStore";
import { loadWorkspaceSession } from "./fileSessionHelpers";

export const DEFAULT_AI_DRAWER_WIDTH = 320;
export const MIN_AI_DRAWER_WIDTH = 300;
export const getMaxAiDrawerWidth = () =>
  Math.max(DEFAULT_AI_DRAWER_WIDTH, Math.floor(window.innerWidth * 0.45));
export const getDefaultAiDrawerWidth = () => DEFAULT_AI_DRAWER_WIDTH;

export interface UseWorkspaceLifecycleOptions {
  isCompiling: () => boolean;
  isUploading: () => boolean;
  onUploadCloseBlocked?: () => void;
  flushHotExitSession: () => void;
  openFileByPath: (filePath: string, fileName: string) => Promise<void>;
  restoreSession: () => Promise<boolean>;
}

export function useWorkspaceLifecycle(options: UseWorkspaceLifecycleOptions) {
  const [activeTab, setActiveTab] = createSignal<ActiveTab | null>(null);
  const [isAiOpen, setIsAiOpen] = createSignal(false);
  const [aiViewMode, setAiViewMode] = createSignal<"chat" | "providers" | "history">("chat");
  const [aiDrawerWidth, setAiDrawerWidth] = createSignal<number>(DEFAULT_AI_DRAWER_WIDTH);
  const [isFullscreen, setIsFullscreen] = createSignal<boolean>(false);

  const updateActiveTab = (tab: ActiveTab | null) => {
    setActiveTab(tab);
    setStringSetting(SETTINGS_KEYS.ACTIVE_TAB, tab);
  };

  const updateAiOpen = (open: boolean) => {
    setIsAiOpen(open);
    setBooleanSetting(SETTINGS_KEYS.AI_OPEN, open);
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch((err: unknown) => {
        logger.debug("ui", "fullscreen request failed", err);
      });
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch((err: unknown) => {
        logger.debug("ui", "fullscreen exit failed", err);
      });
      setIsFullscreen(false);
    }
  };

  const handleFullscreenChange = () => {
    setIsFullscreen(Boolean(document.fullscreenElement));
  };

  const handleWindowResize = () => {
    const maxAllowed = getMaxAiDrawerWidth();
    if (aiDrawerWidth() > maxAllowed) {
      setAiDrawerWidth(maxAllowed);
    }
  };

  const handleBeforeUnload = () => {
    options.flushHotExitSession();
  };


  onMount(async () => {
    const rawAiConfig = getStringSetting(SETTINGS_KEYS.AI_CONFIG, "");
    if (rawAiConfig.includes("apiKeys")) {
      void import("../services/aiConfigStore").then(({ migrateLegacyKeysToKeychain }) =>
        migrateLegacyKeysToKeychain()
      );
    }
    const policyT0 = startPerfTimer();
    void refreshGovernancePolicy().finally(() => endPerfTimer("ui.policy_refresh", policyT0));

    let stopAutoUpdate: (() => void) | undefined;
    let updateIdleTimer: ReturnType<typeof setTimeout> | number | undefined;
    const scheduleAutoUpdate = () => {
      stopAutoUpdate = initAutoUpdateSchedule();
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      updateIdleTimer = window.requestIdleCallback(scheduleAutoUpdate, { timeout: 1500 });
    } else {
      updateIdleTimer = setTimeout(scheduleAutoUpdate, 1500);
    }

    let unlistenCloseRequested: (() => void) | undefined;
    if (isTauri()) {
      void getCurrentWindow()
        .onCloseRequested(async (event) => {
          if (options.isUploading()) {
            event.preventDefault();
            options.onUploadCloseBlocked?.();
            logger.warn("hardware", "Blocked window close while firmware upload is in progress");
            return;
          }
          handleBeforeUnload();
          await handleWindowCloseForUpdate({
            preventDefault: () => event.preventDefault(),
            isCompiling: options.isCompiling(),
            isUploading: options.isUploading(),
          });
        })
        .then((unlisten) => {
          unlistenCloseRequested = unlisten;
        })
        .catch((err: unknown) => {
          logger.warn("updater", "close-request listener registration failed", err);
        });
    }
    onCleanup(() => {
      if (updateIdleTimer !== undefined) {
        if (typeof window !== "undefined" && "cancelIdleCallback" in window && "requestIdleCallback" in window) {
          window.cancelIdleCallback(updateIdleTimer as number);
        } else {
          clearTimeout(updateIdleTimer as ReturnType<typeof setTimeout>);
        }
      }
      stopAutoUpdate?.();
      unlistenCloseRequested?.();
    });

    const maxAllowed = getMaxAiDrawerWidth();
    const savedWidth = getNumberSetting(
      SETTINGS_KEYS.AI_PANEL_WIDTH,
      DEFAULT_AI_DRAWER_WIDTH,
      MIN_AI_DRAWER_WIDTH,
      Math.min(maxAllowed, 449)
    );
    setAiDrawerWidth(savedWidth);

    const savedTab = getStringSetting(SETTINGS_KEYS.ACTIVE_TAB, "");
    if (savedTab === "settings" || savedTab === "ai") {
      setStringSetting(SETTINGS_KEYS.ACTIVE_TAB, null);
    }
    const savedAiOpen = getStringSetting(SETTINGS_KEYS.AI_OPEN, "");
    if (savedAiOpen === "true" || savedTab === "ai") {
      setAiViewMode("chat");
      setIsAiOpen(true);
    }
    const session = loadWorkspaceSession();
    const allowedRestoreTabs = ["files", "git", "downloads"];
    const tabToRestore =
      savedTab && allowedRestoreTabs.includes(savedTab)
        ? savedTab
        : session?.activeTab && allowedRestoreTabs.includes(session.activeTab)
          ? session.activeTab
          : null;

    setActiveTab(tabToRestore ? (tabToRestore as ActiveTab) : null);

    try {
      const restoreT0 = startPerfTimer();
      const urlParams = new URLSearchParams(window.location.search);
      const initialFilePath = urlParams.get("openFile");
      if (initialFilePath) {
        urlParams.delete("openFile");
        const remainingQuery = urlParams.toString();
        const nextUrl = remainingQuery
          ? `${window.location.pathname}?${remainingQuery}`
          : window.location.pathname;
        window.history.replaceState({}, document.title, nextUrl);
        const fileName = getBaseName(initialFilePath) || "sketch.ino";
        await options.openFileByPath(initialFilePath, fileName);
      } else {
        await options.restoreSession();
      }
      endPerfTimer("ui.session_restore", restoreT0);
    } catch (e) {
      logger.warn("files", "Failed to restore initial workspace session", e);
    }

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("beforeunload", handleBeforeUnload);
  });

  onCleanup(() => {
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    window.removeEventListener("resize", handleWindowResize);
    window.removeEventListener("beforeunload", handleBeforeUnload);
  });

  return {
    activeTab,
    setActiveTab,
    updateActiveTab,
    isAiOpen,
    setIsAiOpen,
    updateAiOpen,
    aiViewMode,
    setAiViewMode,
    aiDrawerWidth,
    setAiDrawerWidth,
    isFullscreen,
    toggleFullscreen,
  };
}
