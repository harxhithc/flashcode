import { Component, Show, For } from "solid-js";
import { Send, ChevronDown, Check, Paperclip, X, FileText, Image, AlertTriangle, Square, Brain } from "lucide-solid";
import type { TopModelItem, SavedAIProvider } from "../../services/ai";
import type { ProcessedAttachment, AutonomyMode } from "../../services/attachments/limits";

export interface AIChatInputProps {
  inputMessage: string;
  onInputMessageChange: (val: string) => void;
  onSendMessage: () => void;
  isThinking: boolean;
  activeProvider: SavedAIProvider | null | undefined;
  activeModelDisplayName: string;
  showModelDropdown: boolean;
  onToggleModelDropdown: (show: boolean) => void;
  currentActiveTopModels: TopModelItem[];
  savedProviders: SavedAIProvider[];
  activeProviderId: string | null;
  onQuickSwitchModel: (modelId: string) => void;
  onSetActiveProvider: (provId: string) => void;
  onOpenProviders: () => void;
  setInputRef?: (el: HTMLTextAreaElement) => void;
  attachments?: ProcessedAttachment[];
  sessionDocs?: ProcessedAttachment[];
  onPickAttachments?: () => void;
  onRemoveAttachment?: (id: string) => void;
  onRemoveSessionDoc?: (id: string) => void;
  isDraggingOver?: boolean;
  attachError?: string | null;
  visionWarning?: string | null;
  autonomyMode?: AutonomyMode;
  onChangeAutonomyMode?: (mode: AutonomyMode) => void;
  thinkingMode?: "auto" | "off" | "on";
  onChangeThinkingMode?: (mode: "auto" | "off" | "on") => void;
  supportsThinkingToggle?: boolean;
  onStopAgent?: () => void;
  canAttachDatasheets?: boolean;
}

export const AIChatInput: Component<AIChatInputProps> = (props) => {
  const mode = () => props.autonomyMode ?? "review";
  const allowAttachments = () => props.canAttachDatasheets !== false;
  const MODE_CYCLE: AutonomyMode[] = ["plan", "review", "auto"];
  const cycleMode = () => {
    const index = MODE_CYCLE.indexOf(mode());
    props.onChangeAutonomyMode?.(MODE_CYCLE[(index + 1) % MODE_CYCLE.length]!);
  };
  const modeLabel = () =>
    mode() === "plan" ? "Plan" : mode() === "review" ? "Review" : "Auto";
  const modeTitle = () =>
    mode() === "plan"
      ? "Plan: read-only inspection and a concrete plan (Click for Review)"
      : mode() === "review"
        ? "Review: preview edits in a diff before applying (Click for Auto)"
        : "Auto: apply edits and auto-compile to fix errors (Click for Plan)";

  const thinkMode = () => props.thinkingMode ?? "auto";
  const THINK_CYCLE: ("auto" | "off" | "on")[] = ["auto", "off", "on"];
  const cycleThinkMode = () => {
    const index = THINK_CYCLE.indexOf(thinkMode());
    props.onChangeThinkingMode?.(THINK_CYCLE[(index + 1) % THINK_CYCLE.length]!);
  };
  const thinkLabel = () =>
    thinkMode() === "auto" ? "Auto" : thinkMode() === "off" ? "Off" : "On";
  const thinkTitle = () =>
    thinkMode() === "auto"
      ? "Think: Auto — skips reasoning on greetings, escalates when needed (Click for Off)"
      : thinkMode() === "off"
        ? "Think: Off — suppresses reasoning for fastest responses (Click for On)"
        : "Think: On — enables extended reasoning (Click for Auto)";

  return (
    <div class="p-3">
      <div
        class={`rounded-xl bg-bg-elevated p-2.5 transition-colors duration-150 ease-out flex flex-col gap-2 border ${
          props.isDraggingOver
            ? "border-accent bg-accent-tint"
            : "border-border-subtle focus-within:border-border-strong"
        }`}
      >
        <Show when={(props.attachments?.length ?? 0) > 0}>
          <div class="flex flex-wrap gap-1.5">
            <For each={props.attachments}>
              {(att) => (
                <span
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-bg-canvas border border-border-subtle text-[10px] font-sans text-text-primary max-w-[180px]"
                  title={att.summary}
                >
                  {att.kind === "image" ? (
                    <Image size={10} class="text-[#A78BFA] shrink-0" />
                  ) : (
                    <FileText size={10} class="text-accent-text shrink-0" />
                  )}
                  <span class="truncate">{att.fileName}</span>
                  <button
                    type="button"
                    onClick={() => props.onRemoveAttachment?.(att.id)}
                    class="text-text-muted hover:text-text-primary cursor-pointer shrink-0"
                    title="Remove attachment"
                  >
                    <X size={10} />
                  </button>
                </span>
              )}
            </For>
          </div>
        </Show>

        <Show when={(props.sessionDocs?.length ?? 0) > 0}>
          <div class="flex flex-wrap gap-1.5">
            <For each={props.sessionDocs}>
              {(doc) => (
                <span
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-bg-canvas border border-border-subtle text-[10px] font-sans text-text-secondary max-w-[180px]"
                  title={`${doc.summary} (indexed for this session)`}
                >
                  <FileText size={10} class="shrink-0" />
                  <span class="truncate">{doc.fileName}</span>
                  <button
                    type="button"
                    onClick={() => props.onRemoveSessionDoc?.(doc.id)}
                    class="text-text-muted hover:text-text-primary cursor-pointer shrink-0"
                    title="Remove indexed document"
                  >
                    <X size={10} />
                  </button>
                </span>
              )}
            </For>
          </div>
        </Show>

        <Show when={props.visionWarning}>
          <div class="flex items-center gap-1.5 px-1 text-[10px] font-sans text-warning-text">
            <AlertTriangle size={11} class="shrink-0" />
            <span class="leading-tight">{props.visionWarning}</span>
          </div>
        </Show>

        <Show when={props.attachError}>
          <div class="text-[10px] font-sans text-[#F87171] px-1">
            {props.attachError}
          </div>
        </Show>

        <textarea
          ref={props.setInputRef}
          value={props.inputMessage}
          onInput={(e) => props.onInputMessageChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              props.onSendMessage();
            }
          }}
          rows={2}
          placeholder={
            props.isDraggingOver
              ? "Drop PDF, DOCX, Markdown, CSV, or PNG/JPG datasheet..."
              : props.activeProvider
                ? "Ask Flash to edit code, verify sketch, or drop a datasheet..."
                : "Connect an AI provider to start..."
          }
          class="w-full bg-transparent text-[12px] text-text-primary placeholder:text-text-placeholder focus:outline-none resize-none font-sans leading-relaxed"
        />
        <div class="flex items-center justify-between pt-1 relative gap-1.5">
          {/* Left Controls: Attach + Autonomy Toggle + Model Switcher */}
          <div class="flex items-center gap-1.5 min-w-0 flex-1">
            <Show when={allowAttachments()}>
              <button
                type="button"
                onClick={() => props.onPickAttachments?.()}
                class="p-1.5 rounded-lg bg-bg-canvas hover:bg-bg-hover border border-border-subtle text-text-muted hover:text-accent-text transition-colors cursor-pointer shrink-0"
                title="Attach datasheet (PDF, DOCX, MD, CSV, TXT) or schematic image (PNG, JPG)"
                aria-label="Attach file"
              >
                <Paperclip size={11} />
              </button>
            </Show>

            <button
              type="button"
              onClick={cycleMode}
              class="flex items-center gap-1 px-2 py-1 rounded-md text-[10px] text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer select-none shrink-0"
              title={modeTitle()}
            >
              <span class="font-sans font-medium">{modeLabel()}</span>
            </button>

            <Show when={props.supportsThinkingToggle}>
              <button
                type="button"
                onClick={cycleThinkMode}
                class={`flex items-center gap-1 px-2 py-1 rounded-md text-[10px] transition-colors cursor-pointer select-none shrink-0 ${
                  thinkMode() === "on"
                    ? "bg-accent-tint text-accent-text hover:bg-bg-hover"
                    : thinkMode() === "off"
                      ? "text-text-muted/75 hover:text-text-primary hover:bg-bg-hover"
                      : "text-text-muted hover:text-text-primary hover:bg-bg-hover"
                }`}
                title={thinkTitle()}
                aria-label={thinkTitle()}
              >
                <Brain size={10} class="shrink-0" />
                <span class="font-sans font-medium">{thinkLabel()}</span>
              </button>
            </Show>

            {/* Model indicator button */}
            <button
              type="button"
              onClick={() => props.onToggleModelDropdown(!props.showModelDropdown)}
              class="flex items-center gap-1.5 px-2 py-1 rounded-md text-[10px] text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer select-none min-w-0"
              title="Switch AI model or provider"
            >
              <span
                class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  props.activeProvider ? "bg-[#10B981]" : "bg-[#FF6B00]"
                }`}
              />
              <span class="font-sans font-medium truncate">
                {props.activeModelDisplayName}
              </span>
              <ChevronDown size={10} class="text-text-muted shrink-0" />
            </button>
          </div>

          {/* Model & Provider Menu anchored strictly inside the input container width */}
          <Show when={props.showModelDropdown}>
            <div
              class="fixed inset-0 z-30"
              onClick={() => props.onToggleModelDropdown(false)}
            />
            <div class="absolute inset-x-0 bottom-full mb-2 w-full bg-bg-elevated border border-border-strong rounded-xl shadow-2xl p-1.5 z-40 space-y-0.5 max-h-64 overflow-y-auto overscroll-contain no-scrollbar">
              {/* Section 1: Models for active provider */}
              <Show when={props.activeProvider && props.currentActiveTopModels.length > 0}>
                <div class="px-2 py-1 text-[9px] font-sans font-bold uppercase tracking-wider text-text-muted">
                  {props.activeProvider!.name} Models
                </div>
                <For each={props.currentActiveTopModels}>
                  {(tm) => {
                    const isCurrent = () => props.activeProvider?.selectedModel === tm.id;
                    return (
                      <button
                        type="button"
                        onClick={() => props.onQuickSwitchModel(tm.id)}
                        title={tm.desc}
                        class={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-left text-[11px] font-sans transition-colors cursor-pointer ${
                          isCurrent()
                            ? "bg-bg-hover text-text-primary font-medium"
                            : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                        }`}
                      >
                        <span class="truncate">{tm.name}</span>
                        <Show when={isCurrent()}>
                          <Check size={11} class="text-accent-text shrink-0" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
                <div class="my-1 border-t border-border-subtle" />
              </Show>

              {/* Section 2: Switch Provider */}
              <div class="px-2 py-1 text-[9px] font-sans font-bold uppercase tracking-wider text-text-muted">
                Providers
              </div>
              <For each={props.savedProviders}>
                {(prov) => {
                  const isCurrent = () => props.activeProviderId === prov.id;
                  return (
                    <button
                      type="button"
                      onClick={() => props.onSetActiveProvider(prov.id)}
                      class={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-left text-[11px] font-sans transition-colors cursor-pointer ${
                        isCurrent()
                          ? "bg-bg-hover text-text-primary font-medium"
                          : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                      }`}
                    >
                      <div class="flex items-center gap-2 min-w-0">
                        <span
                          class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isCurrent() ? "bg-success" : "bg-border-strong"
                          }`}
                        />
                        <span class="truncate">{prov.name}</span>
                      </div>
                      <Show when={isCurrent()}>
                        <span class="text-[9px] text-text-muted shrink-0">Active</span>
                      </Show>
                    </button>
                  );
                }}
              </For>

              <div class="my-1 border-t border-border-subtle" />

              {/* Section 3: Configure Providers */}
              <button
                type="button"
                onClick={() => {
                  props.onToggleModelDropdown(false);
                  props.onOpenProviders();
                }}
                class="w-full px-2 py-1 rounded-lg text-left text-[11px] text-text-muted hover:bg-bg-hover hover:text-text-primary transition-colors cursor-pointer font-sans"
              >
                Configure Providers...
              </button>
            </div>
          </Show>

          {/* Stop Agent / Send button */}
          <Show
            when={props.isThinking && props.onStopAgent}
            fallback={
              <button
                type="button"
                onClick={props.onSendMessage}
                disabled={!props.inputMessage.trim() || props.isThinking}
                class="p-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg font-bold transition-[opacity,background-color] duration-150 ease-out disabled:opacity-20 disabled:hover:bg-accent cursor-pointer"
                title="Send (Enter)"
              >
                <Send size={12} />
              </button>
            }
          >
            <button
              type="button"
              onClick={() => props.onStopAgent?.()}
              class="p-1.5 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] text-white transition-colors duration-150 ease-out cursor-pointer shrink-0"
              title="Stop Agent immediately"
              aria-label="Stop Agent"
            >
              <Square size={12} class="fill-current" />
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
};
