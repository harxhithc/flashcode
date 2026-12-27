import { Component, Show, Suspense, createMemo, createSignal, lazy, onCleanup, onMount } from "solid-js";
import { triggerBrowserDownload } from "../services/fs";
import type { SerialPortInfo } from "../services/hardware";
import {
  SETTINGS_KEYS,
  getBooleanSetting,
  setBooleanSetting,
  type LineEndingMode,
} from "../services/settingsStore";
import { stripAnsi } from "../services/ansi";
import { logger } from "../services/logger.ts";
import {
  buildConsoleCopyText,
  copyTextToClipboard,
  type CopyFeedbackState,
} from "../services/ui/clipboard.ts";
import type { PlotterFrame } from "../services/serialPlotterParser";
import { formatHexDumpText } from "../services/serialHexFormatter";
import type { MemoryReport } from "../services/memoryAnalyzer";
import { clearConsoleLineColorCache, countConsoleMatches, filterConsoleLogs } from "../services/ui/consoleSearch.ts";
import type { IndexedLogs } from "../services/ui/logBuffer.ts";
import { useConsoleVirtualizer } from "./console/useConsoleVirtualizer";
import { useConsoleSerialControls } from "./console/useConsoleSerialControls";
import { ConsoleToolbar, type ConsoleViewMode } from "./console/ConsoleToolbar";
import { ConsoleInputBar } from "./console/ConsoleInputBar";
import { ConsoleLogList } from "./console/ConsoleLogList";

const SerialPlotter = lazy(() =>
  import("./SerialPlotter").then((m) => ({ default: m.SerialPlotter }))
);
const MemoryAnalyzerDrawer = lazy(() =>
  import("./MemoryAnalyzerDrawer").then((m) => ({ default: m.MemoryAnalyzerDrawer }))
);

export interface ConsoleProps {
  logBuffer: IndexedLogs;
  logVersion: number;
  getLogsSnapshot: () => string[];
  isCompiling?: boolean;
  rawSerialBytes?: number[];
  memoryReport?: MemoryReport | null;
  plotterFrames?: PlotterFrame[];
  isOpen: boolean;
  isUploading?: boolean;
  lastUploadFailed?: boolean;
  onRetryUpload?: () => void;
  onRetrySafeUpload?: () => void;
  onClose: () => void;
  onClear: () => void;
  onClearPlotter?: () => void;
  onOpenFileAtLine?: (filePath: string, line?: number) => void;
  selectedBoardFqbn?: string | undefined;
  selectedPort?: SerialPortInfo | null;
  baudRate?: number;
  onBaudRateChange?: (baud: number) => void;
  lineEnding?: LineEndingMode;
  onLineEndingChange?: (ending: LineEndingMode) => void;
  autoScroll?: boolean;
  onToggleAutoScroll?: () => void;
  showTimestamp?: boolean;
  onToggleTimestamp?: () => void;
  onSendSerial?: (text: string) => void;
  onResetBoard?: () => void;
  detectedBaud?: number | null;
}

export const Console: Component<ConsoleProps> = (props) => {
  let searchInputRef: HTMLInputElement | undefined;
  let optionsMenuRef: HTMLDivElement | undefined;

  const [viewMode, setViewMode] = createSignal<ConsoleViewMode>("terminal");
  const [serialDisplayMode, setSerialDisplayMode] = createSignal<"text" | "hex">("text");
  const [wordWrap, setWordWrap] = createSignal(false);
  const [isOptionsOpen, setIsOptionsOpen] = createSignal(false);
  const [copyState, setCopyState] = createSignal<CopyFeedbackState>("idle");
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  const [isSearchOpen, setIsSearchOpen] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal("");
  const [isFilterMode, setIsFilterMode] = createSignal(false);
  const activeLogs = createMemo<readonly string[] | IndexedLogs>(() => {
    const q = searchQuery();
    const filter = isFilterMode();
    if (!filter || !q.trim()) return props.logBuffer;
    void props.logVersion;
    return filterConsoleLogs(props.logBuffer, q, filter);
  });
  const matchCount = createMemo(() => {
    const q = searchQuery();
    if (!q.trim()) return 0;
    void props.logVersion;
    return countConsoleMatches(props.logBuffer, q);
  });
  const closeSearch = () => {
    setSearchQuery("");
    setIsFilterMode(false);
    setIsSearchOpen(false);
  };
  const virtualizer = useConsoleVirtualizer({
    logs: activeLogs,
    logVersion: () => props.logVersion,
    isOpen: () => props.isOpen,
    isTerminalView: () => viewMode() === "terminal",
    autoScrollEnabled: () => props.autoScroll !== false,
  });
  const serial = useConsoleSerialControls({
    logs: () => props.logBuffer,
    logVersion: () => props.logVersion,
    isCompiling: () => Boolean(props.isCompiling),
    isConsoleOpen: () => props.isOpen,
    isTerminalView: () => viewMode() === "terminal",
    selectedPort: () => props.selectedPort,
    selectedBoardFqbn: () => props.selectedBoardFqbn,
    onSendSerial: () => props.onSendSerial,
    onResetBoard: () => props.onResetBoard,
  });

  const hexDumpLines = createMemo(() => {
    if (serialDisplayMode() !== "hex") return [];
    const bytes = props.rawSerialBytes || [];
    return bytes.length > 0 ? formatHexDumpText(bytes) : [];
  });

  const handleClear = () => {
    if (viewMode() === "plotter" && props.onClearPlotter) {
      props.onClearPlotter();
      return;
    }
    clearConsoleLineColorCache();
    virtualizer.resetScrollPosition();
    props.onClear();
  };

  const setTransientCopyState = (state: Exclude<CopyFeedbackState, "idle">, delayMs: number) => {
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    setCopyState(state);
    copyResetTimer = setTimeout(() => {
      copyResetTimer = null;
      setCopyState("idle");
    }, delayMs);
  };

  const handleCopyAll = () => {
    const clean = buildConsoleCopyText({
      serialDisplayMode: serialDisplayMode(),
      hexDumpLines: hexDumpLines(),
      allLogs: props.getLogsSnapshot,
      filteredLogs: isFilterMode() && searchQuery().trim() ? (activeLogs() as readonly string[]) : null,
    });
    // Call copyTextToClipboard synchronously inside the click handler (no prior await)
    // so WebKitGTK preserves transient user activation for execCommand("copy").
    void copyTextToClipboard(clean).then((res) => {
      if (res.ok) {
        setTransientCopyState("copied", 1500);
      } else if (res.reason === "empty") {
        setTransientCopyState("empty", 1500);
      } else {
        logger.warn("console", "Failed to copy serial monitor logs", res.error);
        setTransientCopyState("failed", 2000);
      }
    });
  };

  const handleExportLogs = () => {
    const clean = props.getLogsSnapshot().map(stripAnsi).join("\n");
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    triggerBrowserDownload(`flashcode-serial-log-${timestamp}.txt`, clean);
  };

  const handleToggleWrap = () => {
    const next = !wordWrap();
    setWordWrap(next);
    setBooleanSetting(SETTINGS_KEYS.CONSOLE_WORD_WRAP, next);
  };

  onMount(() => {
    virtualizer.loadInitialPanelHeight();
    setWordWrap(getBooleanSetting(SETTINGS_KEYS.CONSOLE_WORD_WRAP, false));
    serial.loadCommandHistory();

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!props.isOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
        e.preventDefault();
        handleClear();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setIsSearchOpen(true);
        setTimeout(() => searchInputRef?.focus(), 50);
      } else if (e.key === "Escape" && isOptionsOpen()) {
        setIsOptionsOpen(false);
      }
    };

    const handleDocMouseDown = (e: MouseEvent) => {
      if (isOptionsOpen() && optionsMenuRef && !optionsMenuRef.contains(e.target as Node)) {
        setIsOptionsOpen(false);
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    window.addEventListener("mousedown", handleDocMouseDown);
    onCleanup(() => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      window.removeEventListener("mousedown", handleDocMouseDown);
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
    });
  });

  return (
    <Show when={props.isOpen}>
      <section
        style={{ height: virtualizer.isMaximized() ? "100%" : `${virtualizer.panelHeight()}px` }}
        class={`bg-bg-deep border-t border-border-subtle flex flex-col font-mono text-xs z-20 relative ${
          virtualizer.isMaximized() ? "fixed inset-x-0 bottom-0 top-10 z-30" : ""
        }`}
      >
        <Show when={!virtualizer.isMaximized()}>
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label="Resize console panel"
            aria-valuenow={virtualizer.panelHeight()}
            aria-valuemin={120}
            aria-valuemax={600}
            onMouseDown={virtualizer.handleResizeStart}
            onDblClick={() => virtualizer.applyAndPersistPanelHeight(240)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp") {
                e.preventDefault();
                virtualizer.applyAndPersistPanelHeight(virtualizer.panelHeight() + 16);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                virtualizer.applyAndPersistPanelHeight(virtualizer.panelHeight() - 16);
              } else if (e.key === "Home" || e.key === "Enter") {
                e.preventDefault();
                virtualizer.applyAndPersistPanelHeight(240);
              }
            }}
            class="h-1.5 w-full bg-transparent focus-visible:bg-border-strong focus-visible:outline-none cursor-ns-resize touch-none absolute top-0 inset-x-0 z-30 transition-colors"
            title="Drag to resize console (Double-click or Enter to reset)"
          />
        </Show>

        <ConsoleToolbar
          viewMode={viewMode()}
          onViewModeChange={setViewMode}
          inputText={serial.inputText()}
          onInputTextChange={serial.setInputText}
          onInputKeyDown={serial.handleInputKeyDown}
          onSend={serial.handleSend}
          selectedPort={props.selectedPort}
          isUploading={props.isUploading}
          lastUploadFailed={props.lastUploadFailed}
          onRetryUpload={props.onRetryUpload}
          onRetrySafeUpload={props.onRetrySafeUpload}
          baudRate={props.baudRate}
          onBaudRateChange={props.onBaudRateChange}
          detectedBaud={props.detectedBaud}
          lineEnding={props.lineEnding}
          onLineEndingChange={props.onLineEndingChange}
          isSearchOpen={isSearchOpen()}
          onToggleSearch={() => {
            const next = !isSearchOpen();
            setIsSearchOpen(next);
            if (next) setTimeout(() => searchInputRef?.focus(), 20);
            else closeSearch();
          }}
          onClear={handleClear}
          isOptionsOpen={isOptionsOpen()}
          onToggleOptions={() => setIsOptionsOpen((v) => !v)}
          onCloseOptions={() => setIsOptionsOpen(false)}
          onOptionsMenuRef={(el) => { optionsMenuRef = el; }}
          serialDisplayMode={serialDisplayMode()}
          onSerialDisplayModeChange={setSerialDisplayMode}
          autoScroll={props.autoScroll}
          userScrolledUp={virtualizer.userScrolledUp()}
          onToggleAutoScroll={props.onToggleAutoScroll}
          onScrollToBottom={virtualizer.scrollToBottom}
          showTimestamp={props.showTimestamp}
          onToggleTimestamp={props.onToggleTimestamp}
          wordWrap={wordWrap()}
          onToggleWrap={handleToggleWrap}
          isMaximized={virtualizer.isMaximized()}
          onToggleMaximized={() => virtualizer.setIsMaximized((v) => !v)}
          dtrLevel={serial.dtrLevel()}
          rtsLevel={serial.rtsLevel()}
          isResetting={serial.isResetting()}
          onToggleDtr={() => void serial.handleToggleDtr()}
          onToggleRts={() => void serial.handleToggleRts()}
          onReset={() => void serial.handleReset()}
          copyState={copyState()}
          onCopyAll={handleCopyAll}
          onExportLogs={handleExportLogs}
          onClose={props.onClose}
        />

        <Show
          when={viewMode() === "terminal"}
          fallback={
            <Show
              when={viewMode() === "plotter"}
              fallback={
                <Suspense fallback={<div class="flex-1 flex items-center justify-center text-xs text-text-muted font-mono">Loading Memory Analyzer...</div>}>
                  <MemoryAnalyzerDrawer report={props.memoryReport || null} />
                </Suspense>
              }
            >
              <Suspense fallback={<div class="flex-1 flex items-center justify-center text-xs text-text-muted font-mono">Loading Serial Plotter...</div>}>
                <SerialPlotter frames={props.plotterFrames || []} onClear={props.onClearPlotter} />
              </Suspense>
            </Show>
          }
        >
          <ConsoleInputBar
            isSearchOpen={isSearchOpen()}
            searchQuery={searchQuery()}
            onSearchQueryChange={setSearchQuery}
            matchCount={matchCount()}
            isFilterMode={isFilterMode()}
            onToggleFilterMode={() => setIsFilterMode((v) => !v)}
            onCloseSearch={closeSearch}
            onSearchInputRef={(el) => { searchInputRef = el; }}
            latestBacktrace={serial.latestBacktrace()}
            isDecodingBacktrace={serial.isDecodingBacktrace()}
            onDecodeBacktrace={() => void serial.handleDecodeLatestBacktrace()}
            decodedFrames={serial.decodedFrames()}
            onClearDecodedFrames={() => serial.setDecodedFrames(null)}
            backtraceError={serial.backtraceError()}
            onOpenFileAtLine={props.onOpenFileAtLine}
          />

          <ConsoleLogList
            serialDisplayMode={serialDisplayMode()}
            hexDumpLines={hexDumpLines()}
            visibleLogs={virtualizer.visibleLogs()}
            topSpacerHeight={virtualizer.topSpacerHeight()}
            bottomSpacerHeight={virtualizer.bottomSpacerHeight()}
            wordWrap={wordWrap()}
            searchQuery={searchQuery()}
            userScrolledUp={virtualizer.userScrolledUp()}
            onBindScrollRef={virtualizer.bindScrollRef}
            onContainerScroll={virtualizer.onContainerScroll}
            onScrollToBottom={virtualizer.scrollToBottom}
          />
        </Show>
      </section>
    </Show>
  );
};
