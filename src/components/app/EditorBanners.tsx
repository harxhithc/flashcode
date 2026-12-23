import { Component, Show } from "solid-js";
import { AlertCircle, Download, Loader2 } from "lucide-solid";
import type { ErrorTranslationResponse, MissingLibraryInfo } from "../../types/api.ts";

export interface BoardMismatchBannerData {
  key: string;
  message: string;
  suggestedFqbn: string;
  suggestedBoardLabel: string;
}

export interface AutoInstallProgressData {
  index: number;
  total: number;
}

export interface EditorBannersProps {
  hasOpenFiles: boolean;
  activeFileName: string;
  autoInstallingLib: string | null;
  autoInstallProgress: AutoInstallProgressData | null;
  boardMismatch: BoardMismatchBannerData | null;
  missingLibs: MissingLibraryInfo[];
  isInstallingLib: boolean;
  activeError: ErrorTranslationResponse | null;
  getLogsText: () => string;
  onSwitchBoardByHint: (fqbn: string) => void;
  onDismissMismatch: (key: string) => void;
  onManageLibrary: (libraryName: string) => void;
  onInstallLibrary: (libraryName: string) => void;
  onInstallAllMissing: () => void;
  onClearMissingLibs: () => void;
  onClearActiveError: () => void;
  onJumpToFileLine: (file: string, line: number) => void;
  onExplainWithFlashAgent: (rawErrorLogs: string) => void;
  onInstallCore: (target: string) => void;
  onApplyFix: (suggestedFix: string) => void;
}

export const EditorBanners: Component<EditorBannersProps> = (props) => {
  const visibleError = () => {
    const err = props.activeError;
    if (!err) return null;
    if (
      props.hasOpenFiles &&
      err.action_kind === "install_library" &&
      err.action_target &&
      props.missingLibs.some(
        (m) => m.suggested_library.toLowerCase() === err.action_target!.toLowerCase()
      )
    ) {
      return null;
    }
    return err;
  };

  return (
    <>
      <Show when={props.hasOpenFiles && props.autoInstallingLib}>
        <div class="bg-bg-elevated border-b border-border-subtle px-3 py-1.5 flex items-center justify-between text-xs font-mono text-text-secondary fc-popover-enter">
          <div class="flex items-center gap-2">
            <Loader2 size={13} class="animate-spin text-accent-text" />
            <span>
              Auto-installing{" "}
              <Show when={(props.autoInstallProgress?.total ?? 0) > 1}>
                <span class="text-text-muted">
                  ({props.autoInstallProgress?.index}/{props.autoInstallProgress?.total}){" "}
                </span>
              </Show>
              <strong class="text-text-primary font-semibold">{props.autoInstallingLib}</strong>...
            </span>
          </div>
          <span class="text-[10px] text-text-muted font-mono">Real Toolchain</span>
        </div>
      </Show>

      <Show when={props.boardMismatch}>
        {(mismatch) => (
          <div class="bg-bg-elevated border-b border-border-subtle px-3 py-2 flex items-center justify-between gap-3 text-xs font-sans">
            <div class="flex items-center gap-2 text-text-primary min-w-0">
              <AlertCircle size={15} class="text-warning-text shrink-0" />
              <span class="truncate">
                <strong class="text-warning-text">Board Mismatch:</strong> {mismatch().message}
              </span>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => props.onSwitchBoardByHint(mismatch().suggestedFqbn)}
                class="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-[#0F0F11] font-bold text-[11px] transition-colors cursor-pointer"
              >
                Switch to {mismatch().suggestedBoardLabel}
              </button>
              <button
                type="button"
                onClick={() => props.onDismissMismatch(mismatch().key)}
                class="px-2 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-secondary hover:text-text-primary text-[11px] transition-colors cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
      </Show>

      <Show when={props.hasOpenFiles && props.missingLibs.length > 0}>
        <div class="bg-bg-elevated border-b border-border-subtle px-3 py-2 flex items-center justify-between text-xs font-mono">
          <Show when={props.missingLibs[0]}>
            {(firstLib) => {
              const matchingErrLine = () => {
                const err = props.activeError;
                if (
                  err?.action_kind === "install_library" &&
                  err.action_target?.toLowerCase() === firstLib().suggested_library.toLowerCase()
                ) {
                  return err.line_number;
                }
                return undefined;
              };
              return (
                <>
                  <div class="flex items-center gap-2 text-text-primary min-w-0">
                    <AlertCircle size={15} class="text-warning-text shrink-0" />
                    <Show when={matchingErrLine()}>
                      {(ln) => (
                        <span class="text-[10px] font-mono text-danger-text shrink-0">
                          L{ln()}
                        </span>
                      )}
                    </Show>
                    <span class="truncate">
                      Missing Library:{" "}
                      <span class="font-semibold text-text-primary">
                        {firstLib().suggested_library}
                      </span>{" "}
                      ({firstLib().header})
                    </span>
                    <Show when={props.missingLibs.length > 1}>
                      <span
                        class="text-[10px] px-1.5 py-0.5 rounded bg-bg-hover text-text-muted shrink-0"
                        title={props.missingLibs
                          .map((m) => `${m.suggested_library} (${m.header})`)
                          .join("\n")}
                      >
                        +{props.missingLibs.length - 1} more
                      </span>
                    </Show>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => props.onManageLibrary(firstLib().suggested_library)}
                      class="px-2.5 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-secondary hover:text-text-primary text-[11px] transition-colors cursor-pointer"
                    >
                      Manage Libraries
                    </button>
                    <button
                      onClick={() =>
                        props.missingLibs.length > 1
                          ? props.onInstallAllMissing()
                          : props.onInstallLibrary(firstLib().suggested_library)
                      }
                      disabled={props.isInstallingLib}
                      class="flex items-center gap-1.5 px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-[#0F0F11] font-bold text-[11px] transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <Show when={props.isInstallingLib} fallback={<Download size={13} />}>
                        <Loader2 size={13} class="animate-spin" />
                      </Show>
                      <span>
                        {props.isInstallingLib
                          ? "Installing..."
                          : props.missingLibs.length > 1
                            ? `Install All (${props.missingLibs.length})`
                            : "Install Library"}
                      </span>
                    </button>
                    <button
                      onClick={() => {
                        if (
                          matchingErrLine() !== undefined ||
                          props.activeError?.action_kind === "install_library"
                        ) {
                          props.onClearActiveError();
                        }
                        props.onClearMissingLibs();
                      }}
                      class="px-2 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-secondary hover:text-text-primary text-[11px] transition-colors cursor-pointer"
                      title="Dismiss notification"
                    >
                      Dismiss
                    </button>
                  </div>
                </>
              );
            }}
          </Show>
        </div>
      </Show>

      <Show when={visibleError()}>
        {(err) => (
          <div class="bg-bg-elevated border-b border-border-subtle px-3 py-1.5 flex items-center justify-between gap-3 text-xs font-sans">
            <div class="flex items-center gap-2 text-text-primary min-w-0">
              <AlertCircle size={14} class="text-danger-text shrink-0" />
              <Show when={err().line_number}>
                <button
                  type="button"
                  onClick={() =>
                    props.onJumpToFileLine(
                      err().file_name || props.activeFileName || "sketch.ino",
                      err().line_number!
                    )
                  }
                  class="text-[10px] font-mono text-danger-text hover:underline shrink-0 cursor-pointer transition-colors"
                  title="Jump to error location"
                >
                  {err().file_name ? `${err().file_name}:` : ""}L{err().line_number}
                </button>
              </Show>
              <span
                class="truncate"
                title={`${err().explanation}${err().suggested_fix ? `\n\nSuggested fix: ${err().suggested_fix}` : ""}`}
              >
                {err().explanation}
              </span>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <Show when={err().action_kind === "info"}>
                <button
                  type="button"
                  onClick={() => props.onExplainWithFlashAgent(props.getLogsText())}
                  class="px-2.5 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-primary font-medium text-[11px] transition-colors cursor-pointer"
                >
                  Explain with Flash
                </button>
              </Show>
              <Show when={err().action_kind === "switch_board" && err().action_target}>
                <button
                  type="button"
                  onClick={() => {
                    const target = err().action_target;
                    if (target) props.onSwitchBoardByHint(target);
                  }}
                  class="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-[#0F0F11] font-semibold text-[11px] transition-colors cursor-pointer"
                >
                  {err().action_label || "Switch Board"}
                </button>
              </Show>
              <Show when={err().action_kind === "install_core" && err().action_target}>
                <button
                  type="button"
                  onClick={() => {
                    const target = err().action_target;
                    if (target) props.onInstallCore(target);
                  }}
                  class="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-[#0F0F11] font-semibold text-[11px] transition-colors cursor-pointer"
                >
                  {err().action_label || `Install ${err().action_target}`}
                </button>
              </Show>
              <Show when={err().action_kind === "install_library" && err().action_target}>
                <button
                  type="button"
                  onClick={() => {
                    const target = err().action_target;
                    if (target) props.onInstallLibrary(target);
                  }}
                  class="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-[#0F0F11] font-semibold text-[11px] transition-colors cursor-pointer"
                >
                  {err().action_label || `Install ${err().action_target}`}
                </button>
              </Show>
              <Show when={err().action_kind === "code_fix"}>
                <button
                  type="button"
                  onClick={() => props.onApplyFix(err().suggested_fix)}
                  class="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-[#0F0F11] font-semibold text-[11px] transition-colors cursor-pointer"
                >
                  Apply Fix
                </button>
              </Show>
              <button
                type="button"
                onClick={props.onClearActiveError}
                class="px-2 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-secondary hover:text-text-primary text-[11px] transition-colors cursor-pointer"
                title="Dismiss notification"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
      </Show>
    </>
  );
};
