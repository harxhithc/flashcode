import { Component, For, Show, createSignal } from "solid-js";
import {
  Check,
  Lock,
  Loader2,
  ChevronDown,
  Maximize,
  Minimize2,
  MoreHorizontal,
  X,
  Sparkles,
  ShieldCheck,
  Square,
  Wifi,
} from "lucide-solid";
import type { BoardInfo, SerialPortInfo, BoardConfigOption } from "../services/hardware";
import { getBaseName, getDirName, stripExtension } from "../services/pathUtils.ts";
import { isOtaPort } from "../services/ota";
import { useGovernancePolicy } from "../services/policy";
import type { UpdatePhase } from "../services/update/core";
import { FileMenu } from "./FileMenu";
import { BoardOptionsPopover } from "./BoardOptionsPopover";

export interface OpenFileItem {
  id: string;
  name: string;
  path: string;
  content: string;
  isDirty: boolean;
}

interface TopBarProps {
  selectedBoard: BoardInfo | null;
  recentBoards: BoardInfo[];
  selectedPort: SerialPortInfo | null;
  isPortTakenOver?: boolean;
  activeFileId?: string;
  activeFileName: string;
  activeFilePath?: string;
  isDirty: boolean;
  openFiles?: OpenFileItem[];
  isCompiling: boolean;
  isUploading: boolean;
  isCancellingUpload?: boolean;
  isConsoleOpen: boolean;
  isAiOpen: boolean;
  isFullscreen?: boolean;
  onSelectBoard: (board: BoardInfo) => void;
  onOpenBoardsManager: () => void;
  onSelectPortClick: () => void;
  onCompile: () => void;
  onUpload: () => void;
  onToggleConsole: () => void;
  onToggleAi: () => void;
  onToggleFullscreen?: () => void;
  // Board Options Configuration
  boardOptions?: BoardConfigOption[];
  selectedBoardOptions?: Record<string, string>;
  onBoardOptionsChange?: (options: Record<string, string>) => void;
  onResetBoardOptionsDefaults?: () => void;
  isLoadingBoardOptions?: boolean;
  // Auto-Updater Notification Pill
  updatePhase?: UpdatePhase;
  updateVersion?: string | undefined;
  updateProgress?: number | undefined;
  onOpenUpdateModal?: () => void;
  // File operations (Menu)
  onNewFile: () => void;
  onNewWindow?: () => void;
  onOpenFile: () => void;
  onOpenExamples?: () => void;
  onCloseFile: () => void;
  onCloseSketch?: () => void;
  onCloseAll?: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onExportSketchProfile?: (() => void) | undefined;
  canExportSketchProfile?: boolean | undefined;
  onSelectTab?: (file: OpenFileItem) => void;
  onCloseTab?: (file: OpenFileItem) => void;
}

export const TopBar: Component<TopBarProps> = (props) => {
  const [isFileMenuOpen, setIsFileMenuOpen] = createSignal(false);
  const [isBoardMenuOpen, setIsBoardMenuOpen] = createSignal(false);
  const governancePolicy = useGovernancePolicy();

  // Derive sketch / project name from active file or first file
  const projectName = () => {
    if (!props.openFiles || props.openFiles.length === 0) return null;
    const mainFile = props.openFiles.find((f) => f.name.endsWith(".ino")) || props.openFiles[0];
    if (!mainFile) return null;
    if (mainFile.path) {
      // If inside sketch folder /path/to/MySketch/MySketch.ino, use folder name
      const folderName = getBaseName(getDirName(mainFile.path));
      const fileName = stripExtension(getBaseName(mainFile.path));
      if (folderName && folderName === fileName) return folderName;
      if (folderName) return folderName;
    }
    return mainFile.name.replace(/\.ino$/, "");
  };

  const hasUnsavedFiles = () => {
    return props.openFiles?.some((f) => f.isDirty) ?? props.isDirty;
  };

  return (
    <header class="h-10 bg-bg-surface border-b border-border-subtle px-3 flex items-center justify-between select-none z-30 font-sans text-xs">
      {/* 1. Left Group: File Menu, Build & Flash Actions, Hardware Selectors */}
      <div class="flex items-center gap-1.5 min-w-0 shrink">
        {/* File Menu (New, Open, Examples, Save, Save As, Close) */}
        <FileMenu
          isOpen={isFileMenuOpen()}
          onToggle={() => setIsFileMenuOpen(!isFileMenuOpen())}
          onClose={() => setIsFileMenuOpen(false)}
          onNewFile={props.onNewFile}
          onNewWindow={props.onNewWindow}
          onOpenFile={props.onOpenFile}
          onOpenExamples={props.onOpenExamples}
          onCloseFile={props.onCloseFile}
          onCloseSketch={props.onCloseSketch}
          onCloseAll={props.onCloseAll}
          onSave={props.onSave}
          onSaveAs={props.onSaveAs}
          onExportSketchProfile={props.onExportSketchProfile}
          canExportSketchProfile={props.canExportSketchProfile}
        />

        {/* Separator */}
        <div class="h-4 w-px bg-bg-hover mx-0.5" />

        {/* Verify / Compile Button */}
        <button
          onClick={() => props.onCompile()}
          disabled={props.isCompiling || props.isUploading || !props.openFiles || props.openFiles.length === 0}
          class={`h-7 flex items-center gap-1.5 px-2.5 rounded text-xs transition-colors border font-medium ${
            props.isCompiling
              ? "bg-bg-hover text-text-muted border-border-strong cursor-wait"
              : !props.openFiles || props.openFiles.length === 0
              ? "bg-bg-elevated/60 text-text-muted border-border-subtle cursor-not-allowed opacity-60"
              : "bg-bg-elevated hover:bg-bg-hover text-text-primary border-border-subtle hover:border-border-strong"
          }`}
          title={!props.openFiles || props.openFiles.length === 0 ? "Open or create a sketch to verify" : "Verify Code (Ctrl+B / Ctrl+R)"}
        >
          <Show when={props.isCompiling}>
            <Loader2 size={12} class="animate-spin text-accent-text" />
          </Show>
          <span class="ui-trim">Verify</span>
        </button>

        {/* Upload / Cancel Upload Button */}
        <button
          onClick={() => props.onUpload()}
          disabled={
            props.isCompiling ||
            props.isCancellingUpload ||
            (!props.isUploading && (!props.openFiles || props.openFiles.length === 0))
          }
          class={`group h-7 flex items-center gap-1.5 px-2.5 rounded text-xs transition-colors border font-medium ${
            props.isCancellingUpload
              ? "bg-bg-hover text-text-muted border-border-strong cursor-wait"
              : props.isUploading
              ? "bg-bg-hover hover:bg-danger/10 text-text-primary hover:text-danger-text border-border-strong hover:border-danger/60 cursor-pointer"
              : props.isCompiling || !props.openFiles || props.openFiles.length === 0
              ? "bg-bg-elevated/60 text-text-muted border-border-subtle cursor-not-allowed opacity-60"
              : "bg-bg-elevated hover:bg-bg-hover text-text-primary border-border-subtle hover:border-border-strong cursor-pointer"
          }`}
          aria-label={
            props.isCancellingUpload
              ? "Stopping upload"
              : props.isUploading
              ? "Cancel upload"
              : "Upload to board"
          }
          title={
            props.isCancellingUpload
              ? "Stopping upload..."
              : props.isUploading
              ? "Click again to stop upload (Ctrl+U)"
              : !props.openFiles || props.openFiles.length === 0
              ? "Open or create a sketch to upload"
              : "Upload to Board (Ctrl+U)"
          }
        >
          <Show when={props.isCancellingUpload}>
            <Loader2 size={12} class="animate-spin text-danger-text shrink-0" />
          </Show>
          <Show when={props.isUploading && !props.isCancellingUpload}>
            <Loader2 size={12} class="animate-spin text-accent-text group-hover:hidden shrink-0" />
            <Square size={10} class="hidden group-hover:block text-danger-text fill-current shrink-0" />
          </Show>
          <span class="ui-trim">
            {props.isCancellingUpload ? "Stopping..." : props.isUploading ? "Cancel" : "Upload"}
          </span>
        </button>

        {/* Separator */}
        <div class="h-4 w-px bg-bg-hover mx-0.5" />

        {/* Board Selector Dropdown */}
        <div class="relative">
          <button
            type="button"
            onClick={() => setIsBoardMenuOpen((open) => !open)}
            class={`h-7 flex items-center gap-1.5 px-2.5 rounded text-xs border transition-colors font-medium cursor-pointer ${
              isBoardMenuOpen()
                ? "bg-bg-hover text-text-primary border-border-strong"
                : "bg-bg-elevated hover:bg-bg-hover text-text-secondary border-border-subtle hover:border-border-strong"
            }`}
            title="Select Target Board"
          >
            <span class="max-w-[140px] truncate ui-trim">
              {props.selectedBoard ? props.selectedBoard.name : "Select Board"}
            </span>
            <ChevronDown
              size={12}
              class={`text-text-muted shrink-0 transition-transform ${
                isBoardMenuOpen() ? "rotate-180" : ""
              }`}
            />
          </button>

          <Show when={isBoardMenuOpen()}>
            <div class="fixed inset-0 z-40" onClick={() => setIsBoardMenuOpen(false)} />
            <div class="absolute left-0 top-full mt-1 w-64 bg-bg-elevated border border-border-subtle rounded-lg shadow-2xl py-1.5 z-50 font-sans text-xs">
              <Show when={props.recentBoards.length > 0}>
                <div class="px-3 pb-1 text-[10px] uppercase tracking-wider text-text-muted">
                  Recent Boards
                </div>
                <For each={props.recentBoards}>
                  {(board) => {
                    const isSelected = () => props.selectedBoard?.fqbn === board.fqbn;
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          props.onSelectBoard(board);
                          setIsBoardMenuOpen(false);
                        }}
                        class={`w-full px-3 py-1.5 flex items-center gap-2 text-left transition-colors cursor-pointer ${
                          isSelected()
                            ? "bg-accent-tint text-accent-text"
                            : "text-text-primary hover:bg-bg-hover"
                        }`}
                        title={board.fqbn}
                      >
                        <div class="min-w-0 flex-1">
                          <div class="truncate text-xs">{board.name}</div>
                          <div class="truncate text-[10px] font-mono text-text-muted">
                            {board.fqbn}
                          </div>
                        </div>
                        <Show when={isSelected()}>
                          <Check size={13} class="text-accent-text shrink-0" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
                <div class="my-1 border-t border-border-subtle" />
              </Show>
              <button
                type="button"
                onClick={() => {
                  props.onOpenBoardsManager();
                  setIsBoardMenuOpen(false);
                }}
                class="w-full px-3 py-1.5 flex items-center gap-2 text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
              >
                <MoreHorizontal size={14} class="text-accent-text shrink-0" />
                <span>More Boards...</span>
              </button>
            </div>
          </Show>
        </div>

        {/* Board Options Config Popover (Upload Speed, CPU Freq, Flash Freq, Partition Scheme, etc.) */}
        <Show when={props.selectedBoard && props.boardOptions && props.boardOptions.length > 0}>
          <BoardOptionsPopover
            baseFqbn={props.selectedBoard!.fqbn}
            boardName={props.selectedBoard!.name}
            options={props.boardOptions!}
            selectedOptions={props.selectedBoardOptions || {}}
            onOptionsChange={props.onBoardOptionsChange || (() => {})}
            onResetDefaults={props.onResetBoardOptionsDefaults}
            isLoading={props.isLoadingBoardOptions}
            onExportSketchProfile={props.onExportSketchProfile}
            canExportSketchProfile={props.canExportSketchProfile}
          />
        </Show>

        {/* Serial Port Dropdown Button (Standardized Padding, Icon, & Balanced Width) */}
        <button
          onClick={props.onSelectPortClick}
          class={`h-7 flex items-center gap-1.5 px-2.5 rounded text-xs border transition-colors font-medium focus:outline-none focus-visible:border-border-strong ${
            props.isPortTakenOver
              ? "bg-bg-elevated hover:bg-bg-hover text-warning-text border-border-subtle hover:border-border-strong"
              : "bg-bg-elevated hover:bg-bg-hover text-text-secondary border-border-subtle hover:border-border-strong"
          }`}
          title={
            props.isPortTakenOver
              ? `Port ${props.selectedPort ? props.selectedPort.port_name : ""} was taken over by another window/process. Click to reassign or take over.`
              : props.selectedPort && (props.selectedPort.isOta || isOtaPort(props.selectedPort.port_name))
              ? `Wireless OTA: ${props.selectedPort.hostname || props.selectedPort.ipAddress || props.selectedPort.port_name}`
              : "Select USB Serial or OTA Port"
          }
        >
          <Show
            when={props.selectedPort && (props.selectedPort.isOta || isOtaPort(props.selectedPort.port_name))}
            fallback={
              <span
                class={`w-2 h-2 rounded-full shrink-0 ${
                  props.isPortTakenOver
                    ? "bg-warning"
                    : props.selectedPort
                    ? "bg-success"
                    : "bg-border-strong"
                }`}
              />
            }
          >
            <Wifi size={12} class="text-accent-text shrink-0" />
          </Show>
          <Show when={props.isPortTakenOver}>
            <Lock size={12} class="shrink-0" />
          </Show>
          <span class="max-w-[110px] truncate font-sans font-medium text-xs ui-trim">
            {props.isPortTakenOver
              ? `${props.selectedPort ? props.selectedPort.port_name : "Port"} (Locked)`
              : props.selectedPort
              ? props.selectedPort.isOta || isOtaPort(props.selectedPort.port_name)
                ? props.selectedPort.hostname || props.selectedPort.ipAddress || props.selectedPort.port_name
                : props.selectedPort.port_name
              : "No Port"}
          </span>
          <ChevronDown size={12} class="text-text-muted shrink-0 ml-auto" />
        </button>

        {/* Project / Sketch Folder Button (Unified with Left Toolbar) */}
        <Show when={projectName()}>
          <div class="h-4 w-px bg-bg-hover mx-0.5" />
          <div
            class="h-7 flex items-center gap-1.5 px-2.5 rounded bg-bg-elevated hover:bg-bg-hover text-xs text-text-secondary border border-border-subtle hover:border-border-strong transition-colors font-medium group"
            title={`Active Sketch: ${projectName()}`}
          >
            <span class="max-w-[130px] truncate font-sans text-xs font-medium text-text-primary ui-trim">
              {projectName()}
            </span>
            <Show when={props.openFiles && props.openFiles.length > 1}>
              <span class="text-[11px] text-text-muted font-sans shrink-0 ui-trim">
                ({props.openFiles!.length})
              </span>
            </Show>
            <Show when={hasUnsavedFiles()}>
              <span
                class="w-2 h-2 rounded-full bg-accent shrink-0"
                title="Unsaved changes in sketch"
              />
            </Show>
            <Show when={props.onCloseSketch}>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  props.onCloseSketch?.();
                }}
                class="p-0.5 rounded hover:bg-bg-hover text-text-muted hover:text-[#EF4444] transition-colors ml-0.5 shrink-0"
                title="Close Sketch / Folder (Ctrl+Shift+W)"
              >
                <X size={12} />
              </button>
            </Show>
          </div>
        </Show>
      </div>

      {/* 2. Center: Clean Spacer */}
      <div class="flex-1 min-w-0" />

      {/* 3. Right Group: Update Badge, Flash Agent, Serial Monitor & Fullscreen (PERMANENTLY ANCHORED) */}
      <div class="flex items-center gap-1.5 shrink-0">
        <Show when={governancePolicy().airGappedMode}>
          <span
            class="h-7 flex items-center gap-1 px-1.5 text-[11px] font-medium text-text-muted shrink-0"
            title="Enterprise Air-Gapped Mode: only local loopback AI endpoints are permitted"
          >
            <ShieldCheck size={12} />
            <span class="hidden lg:inline">Air-Gapped (Local Only)</span>
          </span>
        </Show>

        {/* Background Auto-Update Pill (only shown when update is active or staged) */}
        <Show
          when={
            props.updatePhase === "available" ||
            props.updatePhase === "downloading" ||
            props.updatePhase === "verifying" ||
            props.updatePhase === "ready" ||
            props.updatePhase === "installing"
          }
        >
          <button
            type="button"
            onClick={() => props.onOpenUpdateModal?.()}
            class={`h-7 flex items-center gap-1.5 px-2.5 rounded text-xs transition-colors border cursor-pointer font-medium ${
              props.updatePhase === "ready" || props.updatePhase === "installing"
                ? "bg-bg-elevated hover:bg-bg-hover text-text-secondary border-border-subtle hover:border-border-strong"
                : "bg-bg-elevated hover:bg-bg-hover text-text-secondary border-border-subtle hover:border-border-strong"
            }`}
            title={
              props.updatePhase === "installing"
                ? `Installing FlashCode v${props.updateVersion || ""}...`
                : props.updatePhase === "verifying"
                  ? `Verifying FlashCode v${props.updateVersion || ""} signature...`
                  : props.updatePhase === "ready"
                    ? `FlashCode v${props.updateVersion || ""} is ready — click to restart & apply`
                    : `FlashCode v${props.updateVersion || ""} update available`
            }
          >
            <Sparkles
              size={12}
              class={
                props.updatePhase === "ready"
                  ? "text-success-text"
                  : props.updatePhase === "installing"
                    ? "text-success-text"
                    : "text-accent-text"
              }
            />
            <span class="ui-trim">
              {props.updatePhase === "installing"
                ? "Installing..."
                : props.updatePhase === "verifying"
                  ? "Verifying..."
                  : props.updatePhase === "ready"
                    ? `Restart v${props.updateVersion || ""}`
                    : props.updatePhase === "downloading"
                      ? props.updateProgress && props.updateProgress > 0
                        ? `Updating ${props.updateProgress}%`
                        : "Updating..."
                      : `Update v${props.updateVersion || ""}`}
            </span>
          </button>
        </Show>

        {/* Flash Agent Toggle Button */}
        <button
          onClick={props.onToggleAi}
          class={`h-7 flex items-center px-2.5 rounded text-xs transition-colors border cursor-pointer font-medium ${
            props.isAiOpen
              ? "bg-bg-hover text-text-primary border-border-strong"
              : "bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary border-border-subtle hover:border-border-strong"
          }`}
          title="Toggle Flash AI Agent"
        >
          <span class="ui-trim">Flash Agent</span>
        </button>

        {/* Serial Monitor Toggle Button */}
        <button
          onClick={props.onToggleConsole}
          class={`h-7 flex items-center px-2.5 rounded text-xs transition-colors border cursor-pointer font-medium ${
            props.isConsoleOpen
              ? "bg-bg-hover text-text-primary border-border-strong"
              : "bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary border-border-subtle hover:border-border-strong"
          }`}
          title="Toggle Serial Monitor"
        >
          <span class="ui-trim">Serial Monitor</span>
        </button>

        {/* Fullscreen Toggle */}
        <button
          onClick={props.onToggleFullscreen}
          class={`h-7 w-7 flex items-center justify-center rounded text-xs transition-colors border ${
            props.isFullscreen
              ? "bg-bg-hover text-text-primary border-border-strong"
              : "bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary border-border-subtle hover:border-border-strong"
          }`}
          title={props.isFullscreen ? "Exit Fullscreen (F11)" : "Enter Fullscreen (F11)"}
        >
          <Show when={props.isFullscreen} fallback={<Maximize size={13} class="text-text-muted" />}>
            <Minimize2 size={13} />
          </Show>
        </button>
      </div>
    </header>
  );
};
