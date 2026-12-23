import { Component, createSignal, createEffect, onMount, For, Show } from "solid-js";
import {
  FileCode,
  FilePlus,
  FolderOpen,
  X,
  Clock,
  Trash2,
  Folder,
  Plus,
  RefreshCw,
  FolderGit2,
  ChevronDown,
  ChevronRight,
  FileText,
} from "lucide-solid";
import { OpenFileItem } from "./TopBar";
import { ExamplesSection } from "./ExamplesDrawer";
import { LeftDrawerShell } from "./ui/LeftDrawerShell";
import { SketchbookListSkeleton } from "./ui/Skeletons";
import { getSketchbook, createSketchbookSketch } from "../services/fs";
import { getBaseName, getDirName } from "../services/pathUtils.ts";
import type { SketchbookEntry } from "../types/api.ts";

export interface RecentFileItem {
  name: string;
  path: string;
  lastOpened: number;
}

interface FileExplorerDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  openFiles: OpenFileItem[];
  activeFileId?: string;
  activeFilePath?: string;
  activeFileName: string;
  recentFiles: RecentFileItem[];
  onSelectFile: (file: OpenFileItem) => void;
  onOpenRecentFile: (filePath: string) => void;
  onCloseFile: (file: OpenFileItem) => void;
  onNewFile: () => void;
  onOpenFile: () => void;
  onClearRecents?: () => void;
  onRemoveRecent?: (filePath: string) => void;
  onOpenSketchFromSketchbook?: (sketch: SketchbookEntry) => void;
  onAddNewTabToSketch?: (fileName: string) => void;
  examplesFocusSeq?: number;
}

export const FileExplorerDrawer: Component<FileExplorerDrawerProps> = (props) => {
  const [sketchbookList, setSketchbookList] = createSignal<SketchbookEntry[]>([]);
  const [sketchbookDir, setSketchbookDir] = createSignal<string>("~/Arduino");
  const [isLoadingSketchbook, setIsLoadingSketchbook] = createSignal<boolean>(false);

  // Inline "New Tab to Sketch" input
  const [isAddingTab, setIsAddingTab] = createSignal<boolean>(false);
  const [newTabName, setNewTabName] = createSignal<string>("");

  // Collapsible section toggles
  const [isSketchbookCollapsed, setIsSketchbookCollapsed] = createSignal<boolean>(false);
  const [isRecentsCollapsed, setIsRecentsCollapsed] = createSignal<boolean>(false);
  const [isExamplesExpanded, setIsExamplesExpanded] = createSignal<boolean>(false);
  let examplesSectionRef: HTMLDivElement | undefined;
  let lastExamplesFocusSeq = 0;

  createEffect(() => {
    const seq = props.examplesFocusSeq ?? 0;
    if (seq > lastExamplesFocusSeq) {
      lastExamplesFocusSeq = seq;
      setIsExamplesExpanded(true);
      requestAnimationFrame(() => examplesSectionRef?.scrollIntoView({ block: "nearest" }));
    }
  });

  const refreshSketchbook = async () => {
    setIsLoadingSketchbook(true);
    try {
      const data = await getSketchbook();
      setSketchbookList(data.sketches || []);
      setSketchbookDir(data.sketchbook_dir || "~/Arduino");
    } catch (e) {
      console.error("Failed to load sketchbook", e);
    } finally {
      setIsLoadingSketchbook(false);
    }
  };

  onMount(() => {
    refreshSketchbook();
  });

  createEffect(() => {
    if (props.isOpen) {
      refreshSketchbook();
    }
  });

  const handleCreateNewSketchInSketchbook = async () => {
    try {
      const res = await createSketchbookSketch();
      if (res.success && res.main_file) {
        await refreshSketchbook();
        const found = sketchbookList().find((s) => s.dir_path === res.dir_path);
        if (found && props.onOpenSketchFromSketchbook) {
          props.onOpenSketchFromSketchbook(found);
        } else {
          props.onOpenRecentFile(res.main_file);
        }
      }
    } catch (e) {
      console.error("Failed to create sketch in sketchbook", e);
    }
  };

  const handleConfirmAddTab = () => {
    const name = newTabName().trim();
    if (!name) return;
    props.onAddNewTabToSketch?.(name);
    setNewTabName("");
    setIsAddingTab(false);
  };

  // Derive current sketch name from active file path
  const currentSketchFolderName = () => {
    const active = props.openFiles.find((f) => f.id === props.activeFileId) || props.openFiles[0];
    if (active && active.path && active.path !== "untitled") {
      const dir = getDirName(active.path);
      if (dir) return getBaseName(dir);
    }
    return "Current Sketch";
  };

  return (
    <LeftDrawerShell
      isOpen={props.isOpen}
      title="Sketchbook & Files"
      icon={<FolderGit2 size={14} class="text-accent-text shrink-0" />}
      onClose={props.onClose}
      headerActions={
        <>
          <button
            onClick={handleCreateNewSketchInSketchbook}
            class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
            title="New Sketch in Sketchbook"
          >
            <FilePlus size={13} />
          </button>
          <button
            onClick={props.onOpenFile}
            class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
            title="Open File / Sketch... (Ctrl+O)"
          >
            <FolderOpen size={13} />
          </button>
          <button
            onClick={refreshSketchbook}
            class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
            title="Refresh Sketchbook"
          >
            <RefreshCw size={13} class={isLoadingSketchbook() ? "animate-spin text-accent-text" : ""} />
          </button>
        </>
      }
    >
      {/* Content Body */}
      <div class="flex-1 overflow-y-auto overscroll-contain p-2 space-y-4 bg-bg-surface text-xs">
          {/* Section 1: Current Sketch Files / Tabs */}
          <div>
            <div class="px-2 py-1 text-[10px] uppercase tracking-wider text-text-muted font-semibold flex items-center justify-between">
              <span class="flex items-center gap-1 text-text-primary">
                <Folder size={11} class="text-accent-text" />
                <span class="truncate max-w-[120px]">{currentSketchFolderName()}</span>
                <span class="text-text-muted">({props.openFiles.length})</span>
              </span>
              <button
                onClick={() => setIsAddingTab((prev) => !prev)}
                class="flex items-center gap-0.5 text-[10px] text-accent-text hover:text-accent-hover transition-colors px-1 py-0.5 rounded hover:bg-bg-hover"
                title="Add new header (.h) or source (.cpp) tab to sketch"
              >
                <Plus size={11} />
                <span>New Tab</span>
              </button>
            </div>

            {/* Inline Add Tab Input Box */}
            <Show when={isAddingTab()}>
              <div class="p-2 mb-1 rounded-md bg-bg-elevated border border-border-subtle space-y-1.5 fc-popover-enter">
                <div class="text-[10px] text-text-muted">File name (e.g. config.h, display.cpp):</div>
                <div class="flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="pins.h"
                    value={newTabName()}
                    onInput={(e) => setNewTabName(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleConfirmAddTab();
                      if (e.key === "Escape") setIsAddingTab(false);
                    }}
                    autofocus
                    class="flex-1 bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent focus:outline-none rounded-md px-2 py-1 text-xs font-mono text-text-primary placeholder:text-text-placeholder transition-colors"
                  />
                  <button
                    onClick={handleConfirmAddTab}
                    class="px-2 py-1 rounded-md bg-accent hover:bg-accent-hover text-accent-fg font-bold text-[11px] transition-colors"
                  >
                    Add
                  </button>
                  <button
                    onClick={() => setIsAddingTab(false)}
                    class="p-1 rounded text-text-muted hover:text-text-primary"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            </Show>

            <div class="space-y-0.5 mt-1">
              <Show when={props.openFiles.length === 0}>
                <div class="px-2 py-3 text-center text-text-muted text-[11px] font-mono">
                  No sketch files open
                </div>
              </Show>
              <For each={props.openFiles}>
                {(file) => {
                  const isActive = () =>
                    props.activeFileId ? file.id === props.activeFileId : file.name === props.activeFileName;

                  const isHeader = () => file.name.endsWith(".h") || file.name.endsWith(".hpp");
                  const isCpp = () => file.name.endsWith(".cpp") || file.name.endsWith(".c");
                  const isIno = () => file.name.endsWith(".ino");

                  return (
                    <div
                      onClick={() => props.onSelectFile(file)}
                      class={`group flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${
                        isActive()
                          ? "bg-bg-hover text-text-primary shadow-xs"
                          : "text-text-muted hover:bg-bg-elevated hover:text-text-primary"
                      }`}
                    >
                      <div class="flex items-center gap-2 truncate">
                        <Show when={isIno()}>
                          <FileCode size={13} class={isActive() ? "text-accent-text" : "text-text-muted"} />
                        </Show>
                        <Show when={isHeader()}>
                          <FileText size={13} class={isActive() ? "text-[#A78BFA]" : "text-text-muted"} />
                        </Show>
                        <Show when={isCpp()}>
                          <FileCode size={13} class={isActive() ? "text-[#34D399]" : "text-text-muted"} />
                        </Show>
                        <span class="truncate font-mono text-[11px]">{file.name}</span>
                        <Show when={file.isDirty}>
                          <span
                            class="w-1.5 h-1.5 rounded-full bg-accent flex-shrink-0"
                            title="Unsaved changes"
                          />
                        </Show>
                      </div>

                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onCloseFile(file);
                        }}
                        class="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-border-strong text-text-muted hover:text-[#EF4444] transition-opacity"
                        title="Close File (Ctrl+W)"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  );
                }}
              </For>
            </div>
          </div>

          {/* Section 2: Sketchbook (~/Arduino) */}
          <div class="pt-2 border-t border-border-subtle">
            <div
              onClick={() => setIsSketchbookCollapsed((prev) => !prev)}
              class="px-2 py-1 text-[10px] uppercase tracking-wider text-text-muted font-semibold flex items-center justify-between cursor-pointer hover:text-text-primary"
            >
              <span class="flex items-center gap-1">
                <Show when={isSketchbookCollapsed()} fallback={<ChevronDown size={11} />}>
                  <ChevronRight size={11} />
                </Show>
                <span>Sketchbook ({sketchbookList().length})</span>
              </span>
              <span class="text-[9px] text-text-muted font-mono lowercase truncate max-w-[90px]">
                {sketchbookDir()}
              </span>
            </div>

            <Show when={!isSketchbookCollapsed()}>
              <div class="space-y-0.5 mt-1">
                <Show
                  when={!(isLoadingSketchbook() && sketchbookList().length === 0)}
                  fallback={<SketchbookListSkeleton count={4} />}
                >
                  <Show
                    when={sketchbookList().length > 0}
                    fallback={
                      <div class="px-2.5 py-2 text-text-muted text-[11px] text-center">
                        No sketches found in ~/Arduino.
                      </div>
                    }
                  >
                  <For each={sketchbookList()}>
                    {(sketch) => {
                      const fileCount = () => sketch.files?.length || 1;
                      return (
                        <div
                          onClick={() => {
                            if (props.onOpenSketchFromSketchbook) {
                              props.onOpenSketchFromSketchbook(sketch);
                            } else {
                              props.onOpenRecentFile(sketch.main_file);
                            }
                          }}
                          class="group flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer text-text-muted hover:bg-bg-elevated hover:text-text-primary transition-colors"
                          title={sketch.main_file}
                        >
                          <div class="flex items-center gap-2 truncate min-w-0">
                            <Folder size={13} class="text-accent-text flex-shrink-0" />
                            <div class="truncate">
                              <div class="truncate font-medium text-[11px] text-text-primary">
                                {sketch.name}
                              </div>
                            </div>
                          </div>

                          <span class="text-[10px] font-mono text-text-muted flex-shrink-0">
                            {fileCount()} {fileCount() === 1 ? "file" : "files"}
                          </span>
                        </div>
                      );
                    }}
                  </For>
                  </Show>
                </Show>
              </div>
            </Show>
          </div>

          {/* Section 3: Recent Sketches */}
          <div class="pt-2 border-t border-border-subtle">
            <div
              onClick={() => setIsRecentsCollapsed((prev) => !prev)}
              class="px-2 py-1 text-[10px] uppercase tracking-wider text-text-muted font-semibold flex items-center justify-between cursor-pointer hover:text-text-primary"
            >
              <span class="flex items-center gap-1">
                <Show when={isRecentsCollapsed()} fallback={<ChevronDown size={11} />}>
                  <ChevronRight size={11} />
                </Show>
                <Clock size={10} />
                <span>Recent Sketches</span>
              </span>
              <Show when={props.recentFiles.length > 0 && props.onClearRecents}>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onClearRecents?.();
                  }}
                  class="text-[9px] text-text-muted hover:text-[#EF4444] transition-colors"
                  title="Clear Recent List"
                >
                  Clear
                </button>
              </Show>
            </div>

            <Show when={!isRecentsCollapsed()}>
              <Show
                when={props.recentFiles.length > 0}
                fallback={
                  <div class="px-2.5 py-2 text-text-muted text-[11px] text-center">
                    No recent sketches yet.
                  </div>
                }
              >
                <div class="space-y-0.5 mt-1">
                  <For each={props.recentFiles}>
                    {(recent) => (
                      <div
                        onClick={() => props.onOpenRecentFile(recent.path)}
                        class="group flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer text-text-muted hover:bg-bg-elevated hover:text-text-primary transition-colors"
                        title={recent.path}
                      >
                        <div class="flex flex-col truncate min-w-0 pr-1">
                          <div class="flex items-center gap-1.5">
                            <FileCode size={12} class="text-[#60A5FA] flex-shrink-0" />
                            <span class="truncate font-medium text-[11px]">{recent.name}</span>
                          </div>
                          <span class="text-[9px] text-text-muted truncate mt-0.5 font-mono">
                            {recent.path}
                          </span>
                        </div>

                        <Show when={props.onRemoveRecent}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onRemoveRecent!(recent.path);
                            }}
                            class="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-bg-hover text-text-muted hover:text-[#EF4444] transition-opacity flex-shrink-0"
                            title="Remove from recents"
                          >
                            <Trash2 size={11} />
                          </button>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </div>
          <div ref={examplesSectionRef}>
            <ExamplesSection
              isExpanded={isExamplesExpanded()}
              onToggleExpanded={() => setIsExamplesExpanded((prev) => !prev)}
              onOpenExample={(filePath) => props.onOpenRecentFile(filePath)}
              activeFilePath={props.activeFilePath}
            />
          </div>
        </div>
    </LeftDrawerShell>
  );
};
