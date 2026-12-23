import { Component, Show } from "solid-js";
import { History, Settings, SquarePen, X } from "lucide-solid";

export interface CopilotHeaderProps {
  viewMode: "chat" | "providers" | "history";
  activeTitle: string;
  isCurrentSessionEmpty: boolean;
  savedSessionCount: number;
  isSmallModelMode: boolean;
  smallModelLabel?: string | undefined;
  onSetViewMode: (mode: "chat" | "providers" | "history") => void;
  onCreateNewChat: () => void;
  onClose: () => void;
}

export const CopilotHeader: Component<CopilotHeaderProps> = (props) => {
  return (
    <>
      {/* Top Minimalist Header (matches h-9 FileExplorer / EditorTabBar height) */}
      <div class="h-9 px-3 border-b border-border-subtle flex items-center justify-between bg-bg-canvas shrink-0">
        <div class="flex items-center gap-1.5 min-w-0 pr-2">
          <button
            type="button"
            onClick={() => props.onSetViewMode("chat")}
            class="text-xs font-sans font-semibold text-text-primary tracking-wide hover:opacity-80 cursor-pointer shrink-0 ui-trim"
            title="Flash Agent"
          >
            Flash
          </button>

          <Show when={props.viewMode === "history"}>
            <span class="text-text-muted text-xs ui-trim">/</span>
            <span class="text-xs text-accent-text font-sans font-medium truncate ui-trim">
              History
            </span>
          </Show>

          <Show when={props.viewMode === "providers"}>
            <span class="text-text-muted text-xs ui-trim">/</span>
            <span class="text-xs text-accent-text font-sans font-medium truncate ui-trim">
              Settings
            </span>
          </Show>

          <Show when={props.viewMode === "chat"}>
            <span class="text-text-muted text-xs ui-trim">/</span>
            <button
              type="button"
              onClick={() => props.onSetViewMode("history")}
              class="text-xs text-text-muted hover:text-text-primary font-sans truncate max-w-[150px] text-left cursor-pointer transition-colors ui-trim"
              title={`Current Chat: ${props.activeTitle} (Click to open History)`}
            >
              {props.activeTitle}
            </button>
          </Show>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={props.onCreateNewChat}
            disabled={props.viewMode === "chat" && props.isCurrentSessionEmpty}
            class={`p-1 rounded-md transition-colors ${
              props.viewMode === "chat" && props.isCurrentSessionEmpty
                ? "text-text-muted/35 cursor-default"
                : "text-text-muted hover:text-accent-text hover:bg-bg-hover cursor-pointer"
            }`}
            title={
              props.viewMode === "chat" && props.isCurrentSessionEmpty
                ? "Already in a new chat"
                : "New Chat"
            }
            aria-label="New Chat"
          >
            <SquarePen size={14} />
          </button>

          <button
            type="button"
            onClick={() =>
              props.onSetViewMode(props.viewMode === "history" ? "chat" : "history")
            }
            class={`p-1 rounded-md transition-colors cursor-pointer relative ${
              props.viewMode === "history"
                ? "bg-accent-tint text-accent-text"
                : "text-text-muted hover:text-text-primary hover:bg-bg-hover"
            }`}
            title="Chat History"
            aria-label="Chat History"
          >
            <History size={14} />
            <Show when={props.savedSessionCount > 0}>
              <span class="absolute -top-0.5 -right-0.5 px-1 min-w-[13px] h-[13px] rounded-full bg-bg-hover border border-border-subtle text-text-secondary text-[8px] font-sans font-semibold flex items-center justify-center">
                {props.savedSessionCount}
              </span>
            </Show>
          </button>

          <button
            type="button"
            onClick={() =>
              props.onSetViewMode(props.viewMode === "providers" ? "chat" : "providers")
            }
            class={`p-1 rounded-md transition-colors cursor-pointer ${
              props.viewMode === "providers"
                ? "bg-accent-tint text-accent-text"
                : "text-text-muted hover:text-text-primary hover:bg-bg-hover"
            }`}
            title="AI Providers & Settings"
            aria-label="AI Providers & Settings"
          >
            <Settings size={14} />
          </button>

          <button
            type="button"
            onClick={props.onClose}
            class="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
            title="Close Panel"
            aria-label="Close Panel"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Compact Status Bar for Small-model mode */}
      <Show when={props.isSmallModelMode}>
        <div class="px-3 py-1 border-b border-border-subtle bg-bg-canvas/70 flex items-center justify-between gap-2 shrink-0">
          <span
            class="inline-flex items-center gap-1.5 text-[10px] font-medium text-text-muted"
            title="Compact prompt and reduced output token budget active for this model"
          >
            <span class="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
            Small-model mode
          </span>
          <span class="text-[10px] text-text-muted truncate">{props.smallModelLabel}</span>
        </div>
      </Show>
    </>
  );
};
