import { Component, Show } from "solid-js";
import { Check, Loader2, XCircle } from "lucide-solid";
import type { BoardInfo } from "../services/hardware";
import type { LspStatus } from "../services/lspClient";

interface StatusBarProps {
  selectedBoard: BoardInfo | null;
  isCompiling: boolean;
  isUploading: boolean;
  isCancellingUpload?: boolean;
  lastElapsedMs: number | null;
  lastBuildSuccess?: boolean | null;
  ccacheUsed: boolean;
  lastAction?: "compile" | "upload" | null;
  compileStatusText?: string | null;
  backgroundStatusText?: string | null;
  clangdStatus?: LspStatus;
}

export const StatusBar: Component<StatusBarProps> = (props) => {
  return (
    <footer class="h-6 bg-bg-canvas border-t border-border-subtle px-3 flex items-center justify-between text-[11px] select-none z-30 font-mono text-text-muted">
      {/* Left Status Text */}
      <div class="flex items-center gap-3">
        <Show
          when={props.isCompiling}
          fallback={
            <Show
              when={props.isUploading}
              fallback={
                <Show
                  when={props.backgroundStatusText}
                  fallback={
                    <Show
                      when={props.lastElapsedMs !== null}
                      fallback={<span class="text-text-muted">FlashCode Ready</span>}
                    >
                      <span class="flex items-center gap-1.5 text-text-primary">
                        <Show
                          when={props.lastBuildSuccess !== false}
                          fallback={<XCircle size={12} class="text-[#EF4444]" />}
                        >
                          <Check size={12} class="text-[#10B981]" />
                        </Show>
                        <Show
                          when={props.lastAction === "upload"}
                          fallback={
                            <>
                              <span class="tabular-nums">
                                {props.lastBuildSuccess === false
                                  ? `Build failed in ${props.lastElapsedMs}ms`
                                  : `Build finished in ${props.lastElapsedMs}ms`}
                              </span>
                              <Show when={props.ccacheUsed && props.lastBuildSuccess !== false}>
                                <span class="text-[10px] text-text-muted">
                                  ccache
                                </span>
                              </Show>
                            </>
                          }
                        >
                          <span class="tabular-nums">
                            {props.lastBuildSuccess === false
                              ? `Upload failed in ${props.lastElapsedMs}ms`
                              : `Upload completed in ${props.lastElapsedMs}ms`}
                          </span>
                        </Show>
                      </span>
                    </Show>
                  }
                >
                  <span class="flex items-center gap-1.5 text-accent-text truncate max-w-[420px]">
                    <Loader2 size={11} class="animate-spin shrink-0" />
                    <span class="truncate">{props.backgroundStatusText}</span>
                  </span>
                </Show>
              }
            >
              <span class="flex items-center gap-1.5 text-[#FF6B00]">
                <Loader2 size={11} class="animate-spin shrink-0" />
                <span>{props.isCancellingUpload ? "Stopping upload..." : "Uploading firmware to board..."}</span>
              </span>
            </Show>
          }
        >
          <span class="flex items-center gap-1.5 text-accent-text truncate max-w-[460px]">
            <Loader2 size={11} class="animate-spin shrink-0" />
            <span class="truncate">{props.compileStatusText || "Compiling sketch..."}</span>
          </span>
        </Show>
      </div>

      {/* Right Details */}
      <div class="flex items-center gap-4 text-text-muted">
        <Show when={props.clangdStatus === "ready"}>
          <span class="text-[10px] text-text-muted" title="clangd C++ IntelliSense active">
            clangd
          </span>
        </Show>
        <span>Target: {props.selectedBoard ? props.selectedBoard.architecture.toUpperCase() : "NONE"}</span>
        <span>UTF-8</span>
        <span>C++</span>
      </div>
    </footer>
  );
};
