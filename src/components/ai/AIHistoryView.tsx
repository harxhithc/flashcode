import { Component, Show, For, createSignal } from "solid-js";
import { Clock, MessageSquare, Search, Trash2, X } from "lucide-solid";
import { ChatSession, formatRelativeTime } from "./types";

export interface AIHistoryViewProps {
  sessions: ChatSession[];
  filteredSessions: ChatSession[];
  currentSessionId: string;
  historySearch: string;
  onSearchChange: (query: string) => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onCreateNewChat: () => void;
  onClearAllHistory: () => void;
  onBackToChat: () => void;
}

export const AIHistoryView: Component<AIHistoryViewProps> = (props) => {
  const [confirmingClearAll, setConfirmingClearAll] = createSignal(false);

  return (
    <div class="flex-1 flex flex-col overflow-hidden bg-bg-surface">
      {/* Top Toolbar: Search & New Chat Action */}
      <div class="p-3 border-b border-border-subtle space-y-2.5 bg-bg-canvas">
        <div class="flex items-center justify-between">
          <div class="text-xs font-sans font-semibold text-text-primary">
            Chat Sessions <span class="text-[10px] text-text-muted font-normal">({props.sessions.length})</span>
          </div>
          <button
            type="button"
            onClick={props.onCreateNewChat}
            class="px-2.5 py-1 rounded-lg bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-primary text-[11px] font-sans font-medium transition-colors cursor-pointer"
          >
            New Chat
          </button>
        </div>

        {/* Search filter input */}
        <div class="relative flex items-center">
          <Search size={12} class="absolute left-2.5 text-text-muted" />
          <input
            type="text"
            value={props.historySearch}
            onInput={(e) => props.onSearchChange(e.currentTarget.value)}
            placeholder="Search past conversations..."
            class="w-full bg-bg-elevated border border-border-subtle hover:border-border-strong focus:border-accent rounded-lg pl-8 pr-7 py-1.5 text-xs text-text-primary placeholder:text-text-placeholder focus:outline-none font-mono transition-colors"
          />
          <Show when={props.historySearch}>
            <button
              type="button"
              onClick={() => props.onSearchChange("")}
              class="absolute right-2 text-text-muted hover:text-text-primary cursor-pointer"
            >
              <X size={12} />
            </button>
          </Show>
        </div>
      </div>

      {/* Sessions List */}
      <div class="flex-1 p-3 overflow-y-auto overscroll-contain no-scrollbar space-y-2">
        <Show
          when={props.filteredSessions.length > 0}
          fallback={
            <div class="h-48 flex flex-col items-center justify-center text-center p-4 text-text-muted">
              <MessageSquare size={24} class="mb-2 text-text-muted/50" />
              <p class="text-xs font-sans">
                {props.historySearch ? "No matching chat sessions" : "No past conversations yet"}
              </p>
              <Show when={props.historySearch}>
                <button
                  type="button"
                  onClick={() => props.onSearchChange("")}
                  class="mt-2 text-[11px] text-accent-text hover:underline"
                >
                  Clear search filter
                </button>
              </Show>
            </div>
          }
        >
          <For each={props.filteredSessions}>
            {(session) => {
              const isActive = () => session.id === props.currentSessionId;
              const messageCount = () => (session.messages || []).filter((m) => m.id !== "intro").length;

              return (
                <div
                  class={`group rounded-lg transition-colors duration-150 ease-out px-2.5 py-2 relative flex items-start justify-between gap-2 ${
                    isActive()
                      ? "bg-bg-elevated"
                      : "hover:bg-bg-elevated/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      props.onSelectSession(session.id);
                    }}
                    class="min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none"
                  >
                    <div class="flex items-center gap-1.5 mb-1">
                      <span
                        class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          isActive() ? "bg-accent" : "bg-border-control"
                        }`}
                      />
                      <h4
                        class={`text-xs font-sans font-medium truncate ${
                          isActive() ? "text-text-primary font-semibold" : "text-text-secondary group-hover:text-text-primary"
                        }`}
                      >
                        {session.title}
                      </h4>
                    </div>

                    <div class="flex items-center gap-2 text-[10px] text-text-muted font-sans pl-3">
                      <span class="flex items-center gap-1">
                        <Clock size={10} aria-hidden="true" />
                        <span>{formatRelativeTime(session.updatedAt || session.createdAt)}</span>
                      </span>
                      <span>•</span>
                      <span>{messageCount()} {messageCount() === 1 ? "msg" : "msgs"}</span>
                    </div>
                  </button>

                  {/* Direct Delete Session Action (Single Click) */}
                  <div class="shrink-0 flex items-center">
                    <button
                      type="button"
                      onClick={() => {
                        props.onDeleteSession(session.id);
                      }}
                      aria-label={`Delete chat session ${session.title}`}
                      class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 p-1.5 rounded-lg text-text-muted hover:text-danger-text hover:bg-bg-hover transition-[opacity,color,background-color] duration-150 ease-out cursor-pointer focus-visible:outline-none"
                      title="Delete conversation"
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            }}
          </For>
        </Show>
      </div>

      {/* Bottom Actions: Back to Chat & Clear All History */}
      <div class="p-3 border-t border-border-subtle bg-bg-canvas flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={props.onBackToChat}
          class="px-3 py-1.5 rounded-lg bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary text-[11px] font-sans transition-colors cursor-pointer"
        >
          Back to Chat
        </button>

        <Show when={props.sessions.length > 1}>
          <Show
            when={confirmingClearAll()}
            fallback={
              <button
                type="button"
                onClick={() => setConfirmingClearAll(true)}
                class="px-2.5 py-1.5 rounded-md text-text-muted hover:text-danger-text hover:bg-bg-hover text-[11px] font-sans transition-colors cursor-pointer"
                title="Clear all chat history"
              >
                Clear all
              </button>
            }
          >
            <div class="flex items-center gap-1.5">
              <span class="text-[11px] text-text-secondary">
                Clear all {props.sessions.length} conversations?
              </span>
              <button
                type="button"
                onClick={() => {
                  setConfirmingClearAll(false);
                  props.onClearAllHistory();
                }}
                class="px-2 py-1 rounded-md bg-danger hover:bg-danger/80 text-danger-fg text-[11px] font-medium transition-colors cursor-pointer"
              >
                Clear history
              </button>
              <button
                type="button"
                onClick={() => setConfirmingClearAll(false)}
                class="px-2 py-1 rounded-md bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary text-[11px] transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  );
};
