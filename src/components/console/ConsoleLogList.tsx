import { Component, For, Index, Show } from "solid-js";
import { ArrowDown } from "lucide-solid";
import { hasAnsi, parseAnsiLine } from "../../services/ansi";
import { getConsoleLineColor, splitByMatch } from "../../services/ui/consoleSearch.ts";
import { CONSOLE_LINE_HEIGHT } from "../../services/ui/consoleViewport.ts";

export interface ConsoleLogListProps {
  serialDisplayMode: "text" | "hex";
  hexDumpLines: readonly string[];
  visibleLogs: Array<{ index: number; line: string }>;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
  wordWrap: boolean;
  searchQuery: string;
  userScrolledUp: boolean;
  onBindScrollRef: (el: HTMLDivElement | undefined) => void;
  onContainerScroll: (e: Event) => void;
  onScrollToBottom: () => void;
}

export const ConsoleLogList: Component<ConsoleLogListProps> = (props) => (
  <Show
    when={props.serialDisplayMode === "text"}
    fallback={
      <div class="flex-1 overflow-y-auto font-mono select-text text-xs bg-bg-deep px-3 py-1.5">
        <Show
          when={props.hexDumpLines.length > 0}
          fallback={
            <div class="text-text-muted text-xs py-4">
              Waiting for binary UART bytes in Hex mode...
            </div>
          }
        >
          <For each={props.hexDumpLines}>
            {(hexLine) => (
              <div class="whitespace-pre text-text-secondary leading-[1.83]">{hexLine}</div>
            )}
          </For>
        </Show>
      </div>
    }
  >
    <div
      ref={props.onBindScrollRef}
      onScroll={props.onContainerScroll}
      class="flex-1 overflow-y-auto font-mono select-text text-xs relative bg-bg-deep overscroll-contain"
      classList={{ "overflow-x-auto": !props.wordWrap }}
    >
      <div class="px-3 py-1.5 min-w-full inline-block">
        <div style={{ height: `${props.topSpacerHeight}px` }} aria-hidden="true" />
        <Index each={props.visibleLogs}>
          {(item) => {
            const line = () => item().line;
            const isAnsi = () => hasAnsi(line());
            const query = () => props.searchQuery.trim();

            return (
              <div
                style={{
                  "min-height": `${CONSOLE_LINE_HEIGHT}px`,
                  "line-height": `${CONSOLE_LINE_HEIGHT}px`,
                }}
                class={`${isAnsi() ? "text-text-primary" : getConsoleLineColor(line())} ${
                  props.wordWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                }`}
              >
                <Show
                  when={isAnsi()}
                  fallback={
                    <Show when={query()} fallback={line()}>
                      <For each={splitByMatch(line(), query())}>
                        {(part) => (
                          <Show when={part.isMatch} fallback={part.text}>
                            <mark class="bg-accent-tint text-text-primary rounded-xs px-0.5 font-semibold">
                              {part.text}
                            </mark>
                          </Show>
                        )}
                      </For>
                    </Show>
                  }
                >
                  <For each={parseAnsiLine(line())}>
                    {(span) => (
                      <span
                        class={span.color || "text-text-primary"}
                        classList={{ "font-bold": span.bold }}
                      >
                        <Show when={query()} fallback={span.text}>
                          <For each={splitByMatch(span.text, query())}>
                            {(part) => (
                              <Show when={part.isMatch} fallback={part.text}>
                                <mark class="bg-accent-tint text-text-primary rounded-xs px-0.5 font-semibold">
                                  {part.text}
                                </mark>
                              </Show>
                            )}
                          </For>
                        </Show>
                      </span>
                    )}
                  </For>
                </Show>
              </div>
            );
          }}
        </Index>
        <div style={{ height: `${props.bottomSpacerHeight}px` }} aria-hidden="true" />
      </div>

      <Show when={props.userScrolledUp}>
        <button
          type="button"
          onClick={props.onScrollToBottom}
          class="sticky bottom-2 float-right mr-2 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-secondary hover:text-text-primary shadow-md text-xs font-sans font-medium transition-colors duration-150 ease-out cursor-pointer z-20"
        >
          <ArrowDown size={13} />
          <span>Scroll to bottom</span>
        </button>
      </Show>
    </div>
  </Show>
);
