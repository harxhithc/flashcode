import type { OpenFileItem } from "../components/TopBar";
import type { RecentFileItem } from "../components/FileExplorerDrawer";
import {
  SETTINGS_KEYS,
  getJsonSetting,
  getStringSetting,
  setJsonSetting,
  setStringSetting,
} from "../services/settingsStore.ts";
import { getCurrentWindowLabel } from "../services/ipc.ts";
import { getBaseName } from "../services/pathUtils.ts";

export interface PersistedTab {
  id: string;
  name: string;
  path: string;
  content: string;
  isDirty: boolean;
}

export interface WorkspaceSession {
  version?: number;
  openFiles?: PersistedTab[];
  activeFileId?: string;
  openFilePaths?: string[];
  activeFilePath?: string;
  activeTab?: string | null;
  aiViewMode?: "chat" | "providers" | "history";
}

function isRecentFileArray(val: unknown): val is RecentFileItem[] {
  return (
    Array.isArray(val) &&
    val.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { path?: unknown }).path === "string" &&
        typeof (item as { name?: unknown }).name === "string"
    )
  );
}

export function loadRecentSketches(): RecentFileItem[] {
  return getJsonSetting(SETTINGS_KEYS.RECENT_SKETCHES, isRecentFileArray, []);
}

export function persistRecentSketches(list: RecentFileItem[]): void {
  setJsonSetting(SETTINGS_KEYS.RECENT_SKETCHES, list.slice(0, 15));
}

export function getWorkspaceSessionKey(): string {
  const win = getCurrentWindowLabel();
  if (win && win !== "main") {
    return `${SETTINGS_KEYS.WORKSPACE_SESSION}_${win}`;
  }
  return SETTINGS_KEYS.WORKSPACE_SESSION;
}

export function loadWorkspaceSession(): WorkspaceSession | null {
  try {
    const raw = getStringSetting(getWorkspaceSessionKey(), "");
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;

    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.openFiles)) {
      return parsed as WorkspaceSession;
    }

    if (Array.isArray(record.openFilePaths)) {
      const paths = record.openFilePaths.filter((p): p is string => typeof p === "string");
      return {
        version: 1,
        openFiles: paths.map((p, idx) => ({
          id: `legacy-${idx}`,
          name: getBaseName(p) || "sketch.ino",
          path: p,
          content: "",
          isDirty: false,
        })),
        activeFileId: typeof record.activeFilePath === "string" ? record.activeFilePath : "",
      };
    }
  } catch {
    // Ignore corrupt workspace session JSON
  }
  return null;
}

export function persistWorkspaceSession(
  files: OpenFileItem[],
  activeIdOrPath?: string,
  extra?: { activeTab?: string | null; aiViewMode?: "chat" | "providers" | "history" }
): void {
  const key = getWorkspaceSessionKey();
  if (!files || files.length === 0) {
    setStringSetting(key, null);
    return;
  }

  let activeId = activeIdOrPath || "";
  if (activeId && !files.some((f) => f.id === activeId)) {
    const matchByPath = files.find((f) => f.path === activeId);
    activeId = matchByPath ? matchByPath.id : (files[0]?.id || "");
  } else if (!activeId && files.length > 0) {
    activeId = files[0]?.id || "";
  }

  const session: WorkspaceSession = {
    version: 2,
    openFiles: files.map((f) => {
      const isDirty = Boolean(f.isDirty);
      const path = f.path || "";
      return {
        id: f.id,
        name: f.name,
        path,
        // Clean saved tabs reload from disk on restore; keep full content for dirty/unsaved tabs.
        content: isDirty || !path ? (typeof f.content === "string" ? f.content : "") : "",
        isDirty,
      };
    }),
    activeFileId: activeId,
    activeTab: extra?.activeTab !== undefined ? extra.activeTab : null,
    aiViewMode: extra?.aiViewMode ?? "chat",
  };
  setJsonSetting(key, session);
}
