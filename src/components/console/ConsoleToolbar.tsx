import { Component, Show } from "solid-js";
import {
  ArrowDownToLine,
  Check,
  Clock,
  Copy,
  Download,
  Maximize2,
  Menu,
  Minimize2,
  RotateCw,
  Search,
  Trash2,
  WrapText,
  X,
} from "lucide-solid";
import { STANDARD_BAUD_RATES, type SerialPortInfo } from "../../services/hardware";
import type { LineEndingMode } from "../../services/settingsStore";
import type { CopyFeedbackState } from "../../services/ui/clipboard.ts";
import { SelectMenu } from "../ui/SelectMenu";

export type ConsoleViewMode = "terminal" | "plotter" | "memory";

export interface ConsoleToolbarProps {
  viewMode: ConsoleViewMode;
  onViewModeChange: (mode: ConsoleViewMode) => void;
  inputText: string;
  onInputTextChange: (value: string) => void;
  onInputKeyDown: (e: KeyboardEvent) => void;
  onSend: (e?: Event) => void;
  selectedPort: SerialPortInfo | null | undefined;
  isUploading: boolean | undefined;
  lastUploadFailed: boolean | undefined;
  onRetryUpload: (() => void) | undefined;
  onRetrySafeUpload: (() => void) | undefined;
  baudRate: number | undefined;
  onBaudRateChange: ((baud: number) => void) | undefined;
  detectedBaud: number | null | undefined;
  lineEnding: LineEndingMode | undefined;
  onLineEndingChange: ((ending: LineEndingMode) => void) | undefined;
  isSearchOpen: boolean;
  onToggleSearch: () => void;
  onClear: () => void;
  isOptionsOpen: boolean;
  onToggleOptions: () => void;
  onCloseOptions: () => void;
  onOptionsMenuRef: (el: HTMLDivElement | undefined) => void;
  serialDisplayMode: "text" | "hex";
  onSerialDisplayModeChange: (mode: "text" | "hex") => void;
  autoScroll: boolean | undefined;
  userScrolledUp: boolean;
  onToggleAutoScroll: (() => void) | undefined;
  onScrollToBottom: () => void;
  showTimestamp: boolean | undefined;
  onToggleTimestamp: (() => void) | undefined;
  wordWrap: boolean;
  onToggleWrap: () => void;
  isMaximized: boolean;
  onToggleMaximized: () => void;
  dtrLevel: boolean;
  rtsLevel: boolean;
  isResetting: boolean;
  onToggleDtr: () => void;
  onToggleRts: () => void;
  onReset: () => void;
  copyState: CopyFeedbackState;
  onCopyAll: () => void;
  onExportLogs: () => void;
  onClose: () => void;
}

export const ConsoleToolbar: Component<ConsoleToolbarProps> = (props) => (
  <div class="h-9 bg-bg-surface px-3 border-b border-border-subtle flex items-center justify-between select-none gap-2.5 font-sans text-xs shrink-0 z-20 relative">
    <div class="flex items-center gap-2.5 flex-1 min-w-0">
      <div role="tablist" aria-label="Console views" class="flex items-stretch h-9 gap-1 shrink-0">
        {(
          [
            { id: "terminal", label: "Monitor", title: "Serial Monitor Terminal" },
            { id: "plotter", label: "Plotter", title: "Live Serial Waveform Plotter" },
            { id: "memory", label: "Memory", title: "Flash & SRAM Memory Analyzer" },
          ] as const
        ).map((tab) => (
          <button
            type="button"
            role="tab"
            aria-selected={props.viewMode === tab.id}
            onClick={() => props.onViewModeChange(tab.id)}
            class={`px-2 flex items-center text-[11px] font-medium border-b-2 transition-colors cursor-pointer ${
              props.viewMode === tab.id
                ? "border-accent text-text-primary"
                : "border-transparent text-text-muted hover:text-text-primary"
            }`}
            title={tab.title}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <Show when={props.viewMode === "terminal"}>
        <div class="h-3.5 w-px bg-border-subtle shrink-0" aria-hidden="true" />
        <form onSubmit={props.onSend} class="flex items-center flex-1 min-w-0 max-w-[320px]">
          <input
            type="text"
            value={props.inputText}
            onInput={(e) => props.onInputTextChange(e.currentTarget.value)}
            onKeyDown={props.onInputKeyDown}
            placeholder={props.selectedPort ? "Send serial message..." : "No port"}
            disabled={!props.selectedPort || props.isUploading}
            class="h-7 w-full min-w-0 bg-transparent hover:bg-bg-elevated/60 focus:bg-bg-canvas border border-transparent focus:border-border-subtle text-text-primary placeholder:text-text-placeholder rounded px-2 text-xs focus:outline-none font-mono transition-colors disabled:opacity-50 disabled:hover:bg-transparent disabled:cursor-not-allowed"
          />
        </form>
      </Show>
    </div>

    <div class="flex items-center gap-0.5 shrink-0 font-sans ml-auto">
      <Show when={props.lastUploadFailed && !props.isUploading}>
        <Show when={props.onRetrySafeUpload}>
          <button
            type="button"
            onClick={props.onRetrySafeUpload}
            class="h-6 px-2 mr-1 rounded text-[11px] transition-colors font-medium text-text-secondary hover:text-text-primary hover:bg-bg-hover cursor-pointer shrink-0"
            title="Retry upload with fail-safe 115200 baud rate"
          >
            Safe Retry
          </button>
        </Show>
        <Show when={props.onRetryUpload}>
          <button
            type="button"
            onClick={props.onRetryUpload}
            class="h-6 px-2 mr-1 rounded text-[11px] transition-colors font-medium text-text-secondary hover:text-text-primary hover:bg-bg-hover cursor-pointer shrink-0"
            title="Retry upload"
          >
            Retry
          </button>
        </Show>
      </Show>

      <div class="shrink-0" title="Serial Monitor Baud Rate">
        <SelectMenu
          size="sm"
          searchable={false}
          monospace
          menuAlign="right"
          value={String(props.baudRate || 115200)}
          options={STANDARD_BAUD_RATES.map((baud) => ({ value: String(baud), label: `${baud}` }))}
          onChange={(val) => props.onBaudRateChange?.(Number(val))}
          minMenuWidth={108}
          triggerClass="bg-transparent border-transparent hover:border-transparent hover:bg-bg-hover text-text-secondary hover:text-text-primary font-medium"
          ariaLabel="Serial Monitor Baud Rate"
        />
      </div>

      <Show when={props.viewMode === "terminal"}>
        <button
          type="button"
          onClick={props.onToggleSearch}
          class={`h-7 w-7 flex items-center justify-center rounded transition-colors cursor-pointer shrink-0 ${
            props.isSearchOpen
              ? "bg-accent-tint text-accent-text"
              : "text-text-muted hover:text-text-primary hover:bg-bg-hover"
          }`}
          title="Search logs (Ctrl+F)"
          aria-label="Search logs"
        >
          <Search size={13} />
        </button>
      </Show>

      <button
        type="button"
        onClick={props.onClear}
        class="h-7 w-7 flex items-center justify-center rounded transition-colors text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer shrink-0"
        title="Clear Console (Ctrl+L)"
        aria-label="Clear Console"
      >
        <Trash2 size={13} />
      </button>

      <div ref={props.onOptionsMenuRef} class="relative shrink-0">
        <button
          type="button"
          onClick={props.onToggleOptions}
          class={`h-7 w-7 flex items-center justify-center rounded transition-colors cursor-pointer ${
            props.isOptionsOpen
              ? "bg-accent-tint text-accent-text"
              : "text-text-muted hover:text-text-primary hover:bg-bg-hover"
          }`}
          title="Monitor Options"
          aria-label="Monitor Options"
        >
          <Menu size={13} />
        </button>

        <Show when={props.isOptionsOpen}>
          <div
            class={`absolute right-0 w-56 rounded-lg bg-bg-elevated border border-border-subtle shadow-2xl p-2.5 space-y-2 z-50 text-xs max-h-[calc(100vh-96px)] overflow-y-auto ${
              props.isMaximized ? "top-9" : "bottom-9"
            }`}
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] text-text-muted">Line Ending</span>
              <SelectMenu
                size="sm"
                searchable={false}
                menuAlign="right"
                value={props.lineEnding || "crlf"}
                options={[
                  { value: "crlf", label: "NL & CR" },
                  { value: "lf", label: "Newline" },
                  { value: "cr", label: "CR" },
                  { value: "none", label: "No ending" },
                ]}
                onChange={(val) => {
                  if (val === "crlf" || val === "lf" || val === "cr" || val === "none") {
                    props.onLineEndingChange?.(val);
                  }
                }}
                minMenuWidth={120}
                triggerClass="bg-bg-surface hover:bg-bg-hover font-medium"
                ariaLabel="Line Ending"
              />
            </div>

            <Show when={props.detectedBaud && props.detectedBaud !== (props.baudRate || 115200)}>
              <button
                type="button"
                onClick={() => {
                  props.onBaudRateChange?.(props.detectedBaud!);
                  props.onCloseOptions();
                }}
                class="w-full py-1 px-2 rounded text-[11px] font-mono border bg-bg-elevated hover:bg-bg-hover text-text-primary border-border-subtle cursor-pointer text-left transition-colors"
              >
                Use sketch baud ({props.detectedBaud})
              </button>
            </Show>

            <Show when={props.viewMode === "terminal"}>
              <div class="pt-2 border-t border-border-subtle space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[11px] text-text-muted">Format</span>
                  <div class="flex items-center rounded bg-bg-surface p-0.5 border border-border-subtle">
                    <button
                      type="button"
                      onClick={() => props.onSerialDisplayModeChange("text")}
                      class={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer ${
                        props.serialDisplayMode === "text"
                          ? "bg-bg-hover text-text-primary font-semibold"
                          : "text-text-muted hover:text-text-secondary"
                      }`}
                    >
                      Text
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onSerialDisplayModeChange("hex")}
                      class={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer ${
                        props.serialDisplayMode === "hex"
                          ? "bg-bg-hover text-accent-text font-semibold"
                          : "text-text-muted hover:text-text-secondary"
                      }`}
                    >
                      Hex
                    </button>
                  </div>
                </div>

                <div class="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (props.autoScroll === false) {
                        props.onToggleAutoScroll?.();
                        props.onScrollToBottom();
                      } else if (props.userScrolledUp) {
                        props.onScrollToBottom();
                      } else {
                        props.onToggleAutoScroll?.();
                      }
                    }}
                    class={`flex items-center justify-center gap-1 py-1 rounded border text-[11px] cursor-pointer ${
                      props.autoScroll !== false && !props.userScrolledUp
                        ? "bg-bg-hover text-text-primary border-border-strong"
                        : "bg-bg-surface text-text-muted border-border-subtle hover:text-text-primary"
                    }`}
                  >
                    <ArrowDownToLine size={11} />
                    <span>Autoscroll</span>
                  </button>
                  <button
                    type="button"
                    onClick={props.onToggleTimestamp}
                    class={`flex items-center justify-center gap-1 py-1 rounded border text-[11px] cursor-pointer ${
                      props.showTimestamp
                        ? "bg-bg-hover text-text-primary border-border-strong"
                        : "bg-bg-surface text-text-muted border-border-subtle hover:text-text-primary"
                    }`}
                  >
                    <Clock size={11} />
                    <span>Timestamps</span>
                  </button>
                  <button
                    type="button"
                    onClick={props.onToggleWrap}
                    class={`flex items-center justify-center gap-1 py-1 rounded border text-[11px] cursor-pointer ${
                      props.wordWrap
                        ? "bg-bg-hover text-text-primary border-border-strong"
                        : "bg-bg-surface text-text-muted border-border-subtle hover:text-text-primary"
                    }`}
                  >
                    <WrapText size={11} />
                    <span>Wrap</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      props.onToggleMaximized();
                      props.onCloseOptions();
                    }}
                    class="flex items-center justify-center gap-1 py-1 rounded border text-[11px] bg-bg-surface text-text-muted border-border-subtle hover:text-text-primary cursor-pointer"
                  >
                    <Show when={props.isMaximized} fallback={<Maximize2 size={11} />}>
                      <Minimize2 size={11} />
                    </Show>
                    <span>{props.isMaximized ? "Restore" : "Maximize"}</span>
                  </button>
                </div>
              </div>
            </Show>

            <div class="pt-2 border-t border-border-subtle flex items-center gap-1.5">
              <button
                type="button"
                onClick={props.onToggleDtr}
                disabled={!props.selectedPort || props.isUploading}
                class={`flex-1 py-1 rounded text-[10px] font-mono border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  props.dtrLevel
                    ? "bg-bg-hover text-text-primary border-border-strong font-semibold"
                    : "bg-bg-surface text-text-muted border-border-subtle hover:text-text-primary"
                }`}
              >
                DTR
              </button>
              <button
                type="button"
                onClick={props.onToggleRts}
                disabled={!props.selectedPort || props.isUploading}
                class={`flex-1 py-1 rounded text-[10px] font-mono border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  props.rtsLevel
                    ? "bg-bg-hover text-text-primary border-border-strong font-semibold"
                    : "bg-bg-surface text-text-muted border-border-subtle hover:text-text-primary"
                }`}
              >
                RTS
              </button>
              <button
                type="button"
                onClick={props.onReset}
                disabled={!props.selectedPort || props.isUploading}
                class="flex-1 flex items-center justify-center gap-1 py-1 rounded text-[10px] border bg-bg-surface hover:bg-bg-hover text-text-secondary border-border-subtle cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title="Reset Target Board"
              >
                <RotateCw size={10} class={props.isResetting ? "animate-spin text-accent-text" : ""} />
                <span>Reset</span>
              </button>
            </div>

            <Show when={props.viewMode === "terminal"}>
              <div class="pt-2 border-t border-border-subtle flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={props.onCopyAll}
                  title={
                    props.copyState === "failed"
                      ? "Copy failed — check clipboard permissions"
                      : props.copyState === "empty"
                        ? "No logs to copy"
                        : "Copy displayed logs"
                  }
                  class={`flex-1 flex items-center justify-center gap-1 py-1 rounded border bg-bg-surface hover:bg-bg-hover border-border-subtle text-[11px] cursor-pointer ${
                    props.copyState === "failed" ? "text-danger-text" : "text-text-secondary"
                  }`}
                >
                  <Show
                    when={props.copyState === "copied"}
                    fallback={
                      <Show
                        when={props.copyState === "failed"}
                        fallback={<Copy size={11} class={props.copyState === "empty" ? "text-text-muted" : ""} />}
                      >
                        <X size={11} class="text-danger-text" />
                      </Show>
                    }
                  >
                    <Check size={11} class="text-success-text" />
                  </Show>
                  <span>
                    {props.copyState === "copied"
                      ? "Copied"
                      : props.copyState === "failed"
                        ? "Failed"
                        : props.copyState === "empty"
                          ? "Empty"
                          : "Copy"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={props.onExportLogs}
                  class="flex-1 flex items-center justify-center gap-1 py-1 rounded border bg-bg-surface hover:bg-bg-hover text-text-secondary border-border-subtle text-[11px] cursor-pointer"
                >
                  <Download size={11} />
                  <span>Export</span>
                </button>
              </div>
            </Show>
          </div>
        </Show>
      </div>

      <button
        type="button"
        onClick={props.onClose}
        class="h-7 w-7 flex items-center justify-center rounded transition-colors text-text-muted hover:text-[#EF4444] hover:bg-bg-hover cursor-pointer shrink-0"
        title="Close Serial Monitor"
        aria-label="Close Serial Monitor"
      >
        <X size={13} />
      </button>
    </div>
  </div>
);
