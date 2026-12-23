import { Component, For, Show } from "solid-js";
import { Bug, Filter, Search, X } from "lucide-solid";
import type { DecodedFrame, DetectedBacktraceBlock } from "../../services/backtraceParser";
import { getBaseName } from "../../services/pathUtils.ts";

export interface ConsoleInputBarProps {
  isSearchOpen: boolean;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  matchCount: number;
  isFilterMode: boolean;
  onToggleFilterMode: () => void;
  onCloseSearch: () => void;
  onSearchInputRef: (el: HTMLInputElement | undefined) => void;
  latestBacktrace: DetectedBacktraceBlock | null;
  isDecodingBacktrace: boolean;
  onDecodeBacktrace: () => void;
  decodedFrames: DecodedFrame[] | null;
  onClearDecodedFrames: () => void;
  backtraceError: string | null;
  onOpenFileAtLine: ((filePath: string, line?: number) => void) | undefined;
}

export const ConsoleInputBar: Component<ConsoleInputBarProps> = (props) => (
  <>
    <Show when={props.isSearchOpen}>
      <div class="h-8 bg-bg-canvas px-3 border-b border-border-subtle focus-within:border-accent flex items-center gap-2 font-sans text-xs shrink-0 transition-colors">
        <Search size={12} class="text-text-muted shrink-0" />
        <input
          ref={props.onSearchInputRef}
          type="text"
          value={props.searchQuery}
          onInput={(e) => props.onSearchQueryChange(e.currentTarget.value)}
          placeholder="Search or filter console output..."
          class="flex-1 min-w-0 bg-transparent text-xs text-text-primary placeholder:text-text-placeholder focus:outline-none font-mono"
        />
        <Show when={props.searchQuery.trim()}>
          <span class="text-[10px] text-text-muted font-mono shrink-0">
            {props.matchCount} matches
          </span>
          <button
            type="button"
            onClick={props.onToggleFilterMode}
            class={`h-5 px-1.5 rounded flex items-center gap-1 text-[10px] transition-colors border cursor-pointer shrink-0 ${
              props.isFilterMode
                ? "bg-bg-hover text-text-primary border-border-strong"
                : "bg-bg-elevated text-text-muted hover:text-text-primary border-border-subtle"
            }`}
            title={
              props.isFilterMode
                ? "Showing matching lines only"
                : "Filter view to matching lines"
            }
          >
            <Filter size={10} />
            <span>Filter</span>
          </button>
        </Show>
        <button
          type="button"
          onClick={props.onCloseSearch}
          class="p-1 rounded text-text-muted hover:text-text-primary cursor-pointer shrink-0"
          title="Close search"
          aria-label="Close search"
        >
          <X size={12} />
        </button>
      </div>
    </Show>

    <Show when={props.latestBacktrace}>
      {(bt) => (
        <div class="px-3 py-1.5 bg-bg-elevated border-b border-border-subtle flex flex-col gap-1.5 shrink-0">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 text-danger-text text-[11px] font-sans">
              <Bug size={12} class="shrink-0" />
              <span>Crash / Backtrace detected ({bt().addresses.length} addresses)</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                onClick={props.onDecodeBacktrace}
                disabled={props.isDecodingBacktrace}
                class="px-2 py-0.5 rounded bg-bg-hover hover:bg-border-strong text-text-primary border border-border-subtle text-[11px] font-sans font-medium cursor-pointer disabled:opacity-50 transition-colors"
              >
                {props.isDecodingBacktrace ? "Decoding..." : "Decode Backtrace"}
              </button>
              <Show when={props.decodedFrames}>
                <button
                  type="button"
                  onClick={props.onClearDecodedFrames}
                  class="p-0.5 text-text-muted hover:text-text-primary cursor-pointer"
                  title="Dismiss decoded frames"
                >
                  <X size={12} />
                </button>
              </Show>
            </div>
          </div>

          <Show when={props.backtraceError}>
            <div class="text-[11px] text-warning-text font-mono">{props.backtraceError}</div>
          </Show>

          <Show when={props.decodedFrames && props.decodedFrames.length > 0}>
            <div class="max-h-28 overflow-y-auto rounded bg-bg-surface border border-border-subtle p-1.5 font-mono text-[10px] space-y-0.5">
              <For each={props.decodedFrames!}>
                {(frame, idx) => (
                  <div class="flex items-center justify-between gap-2 px-1.5 py-0.5 rounded hover:bg-bg-elevated">
                    <span class="text-text-muted shrink-0">
                      #{idx()} {frame.address}
                    </span>
                    <span class="text-accent-text truncate flex-1">{frame.functionName}</span>
                    <Show
                      when={frame.filePath}
                      fallback={<span class="text-text-muted">??</span>}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          props.onOpenFileAtLine?.(frame.filePath!, frame.line ?? undefined)
                        }
                        class="text-emerald-400 hover:underline truncate max-w-[220px] cursor-pointer"
                        title={`${frame.filePath}${frame.line ? `:${frame.line}` : ""}`}
                      >
                        {getBaseName(frame.filePath!)}
                        {frame.line ? `:${frame.line}` : ""}
                      </button>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  </>
);
