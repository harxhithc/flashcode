import { createSignal, onCleanup, onMount } from "solid-js";
import type { OpenFileItem } from "../components/TopBar";
import type { RecentFileItem } from "../components/FileExplorerDrawer";
import { readFileDirect } from "../services/fs";
import { getBaseName } from "../services/pathUtils.ts";
import { logger } from "../services/logger.ts";
import {
  loadRecentSketches,
  loadWorkspaceSession,
  persistRecentSketches,
  persistWorkspaceSession,
} from "./fileSessionHelpers";

export interface UseSketchSessionOptions {
  openFiles: () => OpenFileItem[];
  activeFileId: () => string;
  isDirty: () => boolean;
  getLiveCode: () => string;
  getActiveTab?: () => string | null;
  getAiViewMode?: () => "chat" | "providers" | "history";
  setOpenFiles: (files: OpenFileItem[]) => void;
  applyActiveTabState: (tab: OpenFileItem, dirtyOverride?: boolean) => void;
  onSketchCounterAdvance?: (num: number) => void;
}

export function useSketchSession(options: UseSketchSessionOptions) {
  const [recentFiles, setRecentFiles] = createSignal<RecentFileItem[]>([]);
  let sessionDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  onMount(() => {
    setRecentFiles(loadRecentSketches());
  });

  onCleanup(() => {
    if (sessionDebounceTimer) {
      clearTimeout(sessionDebounceTimer);
      sessionDebounceTimer = null;
    }
  });

  const flushHotExitSession = () => {
    if (sessionDebounceTimer) {
      clearTimeout(sessionDebounceTimer);
      sessionDebounceTimer = null;
    }
    const currentFiles = options.openFiles();
    if (!currentFiles || currentFiles.length === 0) {
      persistWorkspaceSession([], "");
      return;
    }
    const currentId = options.activeFileId();
    const liveCode = options.getLiveCode();
    const updated = currentFiles.map((f) =>
      f.id === currentId ? { ...f, content: liveCode, isDirty: options.isDirty() } : f
    );
    const rawTab = options.getActiveTab ? options.getActiveTab() : null;
    const activeTab = rawTab === "settings" ? null : rawTab;
    const rawViewMode = options.getAiViewMode ? options.getAiViewMode() : "chat";
    const aiViewMode = rawViewMode === "providers" ? "chat" : rawViewMode;
    persistWorkspaceSession(updated, currentId, { activeTab, aiViewMode });
  };

  const scheduleSessionPersist = (delay = 400) => {
    if (sessionDebounceTimer) clearTimeout(sessionDebounceTimer);
    sessionDebounceTimer = setTimeout(() => {
      flushHotExitSession();
    }, delay);
  };

  const addRecent = (filePath: string, fileName: string) => {
    if (!filePath) return;
    const item: RecentFileItem = {
      path: filePath,
      name: fileName,
      lastOpened: Date.now(),
    };
    const updated = [item, ...recentFiles().filter((r) => r.path !== filePath)].slice(0, 15);
    setRecentFiles(updated);
    persistRecentSketches(updated);
  };

  const restoreSession = async (): Promise<boolean> => {
    try {
      if (typeof window !== "undefined") {
        const urlParams = new URLSearchParams(window.location.search);
        const sketchParam = urlParams.get("sketch");
        if (sketchParam) {
          try {
            const diskRes = await readFileDirect(sketchParam);
            if (diskRes.success && diskRes.content !== undefined) {
              const fileName = getBaseName(sketchParam) || "sketch.ino";
              const newFile: OpenFileItem = {
                id: `sketch-${Date.now()}`,
                name: fileName,
                path: sketchParam,
                content: diskRes.content,
                isDirty: false,
              };
              options.setOpenFiles([newFile]);
              options.applyActiveTabState(newFile, false);
              addRecent(newFile.path, newFile.name);
              return true;
            }
          } catch (err: unknown) {
            logger.warn("files", "failed to restore initial file from URL", err);
          }
        }
      }

      const session = loadWorkspaceSession();
      if (!session || !session.openFiles || session.openFiles.length === 0) {
        return false;
      }

      const restoredFiles: OpenFileItem[] = await Promise.all(
        session.openFiles.map(async (tab) => {
          const match = tab.name.match(/^sketch_(\d+)\.ino$/);
          if (match?.[1]) {
            const num = parseInt(match[1], 10);
            if (!isNaN(num)) {
              options.onSketchCounterAdvance?.(num);
            }
          }

          let content = tab.content;
          if (tab.path && !tab.isDirty) {
            try {
              const diskRes = await readFileDirect(tab.path);
              if (diskRes.success && diskRes.content !== undefined) {
                content = diskRes.content;
              }
            } catch {
              // Keep persisted content as fallback
            }
          }

          return {
            id: tab.id || `file-${Date.now()}-${tab.name}`,
            name: tab.name,
            path: tab.path || "",
            content: typeof content === "string" ? content : "",
            isDirty: !!tab.isDirty,
          };
        })
      );

      if (restoredFiles.length === 0) return false;

      const targetActive =
        restoredFiles.find((f) => f.id === session.activeFileId) || restoredFiles[0]!;
      options.setOpenFiles(restoredFiles);
      options.applyActiveTabState(targetActive);
      return true;
    } catch (e) {
      logger.warn("files", "Failed to restore workspace session", e);
      return false;
    }
  };

  return {
    recentFiles,
    setRecentFiles,
    addRecent,
    flushHotExitSession,
    scheduleSessionPersist,
    restoreSession,
  };
}
