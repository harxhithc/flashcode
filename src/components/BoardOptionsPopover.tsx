import { Component, For, Show, createSignal, onMount, onCleanup, createMemo } from "solid-js";
import { SlidersHorizontal, RotateCcw, Check, Copy, ChevronDown, X, FileCog } from "lucide-solid";
import type { BoardConfigOption } from "../services/hardware";
import { constructFullFqbn } from "../services/fqbn.ts";
import { SelectMenu } from "./ui/SelectMenu";
import { SkeletonBar } from "./ui/Skeletons";

export interface BoardOptionsPopoverProps {
  baseFqbn: string;
  boardName: string;
  options: BoardConfigOption[];
  selectedOptions: Record<string, string>;
  onOptionsChange: (newOptions: Record<string, string>) => void;
  onResetDefaults?: (() => void) | undefined;
  isLoading?: boolean | undefined;
  onExportSketchProfile?: (() => void) | undefined;
  canExportSketchProfile?: boolean | undefined;
}

export const BoardOptionsPopover: Component<BoardOptionsPopoverProps> = (props) => {
  const [isOpen, setIsOpen] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  let containerRef: HTMLDivElement | undefined;

  // Compute full FQBN with current options
  const fullFqbn = createMemo(() => {
    return constructFullFqbn(props.baseFqbn, props.selectedOptions);
  });

  // Count how many options differ from platform defaults
  const modifiedCount = createMemo(() => {
    let count = 0;
    for (const opt of props.options) {
      const currentVal = props.selectedOptions[opt.option] || opt.defaultValue;
      if (currentVal && opt.defaultValue && currentVal !== opt.defaultValue) {
        count++;
      }
    }
    return count;
  });

  const handleSelectChange = (optionKey: string, newValue: string) => {
    const updated = { ...props.selectedOptions, [optionKey]: newValue };
    props.onOptionsChange(updated);
  };

  const handleReset = () => {
    const defaults: Record<string, string> = {};
    for (const opt of props.options) {
      if (opt.defaultValue) {
        defaults[opt.option] = opt.defaultValue;
      }
    }
    props.onOptionsChange(defaults);
    props.onResetDefaults?.();
  };

  const handleCopyFqbn = async () => {
    try {
      await navigator.clipboard.writeText(fullFqbn());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  // Click outside and Escape key handling
  onMount(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target instanceof Element && target.closest('[data-select-menu-portal="true"]')) {
        return;
      }
      if (containerRef && target && !containerRef.contains(target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && isOpen()) {
        setIsOpen(false);
      }
    };

    window.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);

    onCleanup(() => {
      window.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    });
  });

  return (
    <Show
      when={props.options.length > 0}
      fallback={
        <Show when={props.isLoading}>
          <SkeletonBar class="h-7 w-16 rounded" />
        </Show>
      }
    >
      <div class="relative inline-block" ref={containerRef}>
        {/* Trigger Button (standardized topbar dimensions h-7 px-2.5) */}
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen())}
          class={`h-7 flex items-center gap-1.5 px-2.5 rounded text-xs transition-colors font-medium border cursor-pointer ${
            isOpen()
              ? "bg-bg-hover text-text-primary border-border-strong"
              : modifiedCount() > 0
              ? "bg-bg-elevated hover:bg-bg-hover text-text-primary border-border-subtle hover:border-border-strong"
              : "bg-bg-elevated hover:bg-bg-hover text-text-secondary border-border-subtle hover:border-border-strong"
          }`}
          title={`Configure options for ${props.boardName} (${props.options.length} options available)`}
        >
          <span class="text-xs ui-trim">Config</span>
          <Show when={modifiedCount() > 0}>
            <span
              class="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
              title={`${modifiedCount()} non-default setting(s) active`}
            />
          </Show>
          <ChevronDown size={11} class={`text-text-muted transition-transform ${isOpen() ? "rotate-180" : ""}`} />
        </button>

        {/* Dropdown Popover */}
        <Show when={isOpen()}>
          <div class="absolute left-0 top-full mt-1.5 z-50 w-88 bg-bg-surface border border-border-subtle rounded-lg shadow-2xl overflow-hidden font-sans text-xs fc-popover-enter">
            {/* Popover Header */}
            <div class="px-3 py-2.5 border-b border-border-subtle bg-bg-elevated flex items-center justify-between">
              <div class="flex items-center gap-1.5 min-w-0">
                <SlidersHorizontal size={13} class="text-accent-text shrink-0" />
                <div class="min-w-0">
                  <h4 class="font-semibold text-text-primary text-xs leading-none">Board Options</h4>
                  <p class="text-[10px] text-text-muted truncate font-mono mt-0.5" title={props.boardName}>
                    {props.boardName}
                  </p>
                </div>
              </div>

              <div class="flex items-center gap-1 shrink-0 ml-2">
                <Show when={modifiedCount() > 0}>
                  <button
                    type="button"
                    onClick={handleReset}
                    class="h-6 flex items-center gap-1 px-1.5 rounded text-[11px] text-text-muted hover:text-accent-text hover:bg-bg-hover transition-colors cursor-pointer"
                    title="Reset all options to board defaults"
                  >
                    <RotateCcw size={11} />
                    <span>Reset</span>
                  </button>
                </Show>

                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
                  title="Close options"
                >
                  <X size={13} />
                </button>
              </div>
            </div>

            {/* Options List */}
            <div class="max-h-76 overflow-y-auto p-3 space-y-2.5 divide-y divide-[#27272A]/40">
              <For each={props.options}>
                {(opt, idx) => {
                  const currentValue = () => props.selectedOptions[opt.option] || opt.defaultValue || (opt.values[0]?.value ?? "");
                  const isModified = () => {
                    const cur = currentValue();
                    return opt.defaultValue ? cur !== opt.defaultValue : false;
                  };

                  return (
                    <div class={`${idx() > 0 ? "pt-2.5" : ""} space-y-1`}>
                      <div class="flex items-center justify-between">
                        <label
                          for={`board-opt-${opt.option}`}
                          class="text-[11px] font-medium text-text-secondary flex items-center gap-1"
                        >
                          <span>{opt.optionLabel}</span>
                          <Show when={isModified()}>
                            <span class="text-[10px] text-text-muted font-mono">
                              custom
                            </span>
                          </Show>
                        </label>
                      </div>

                      <SelectMenu
                        id={`board-opt-${opt.option}`}
                        size="sm"
                        value={currentValue()}
                        options={opt.values.map((val) => ({
                          value: val.value,
                          label: val.valueLabel,
                        }))}
                        onChange={(val) => handleSelectChange(opt.option, val)}
                        triggerClass={
                          isModified()
                            ? "focus-visible:border-accent"
                            : ""
                        }
                        ariaLabel={opt.optionLabel}
                      />
                    </div>
                  );
                }}
              </For>
            </div>

            {/* Popover Footer (effective FQBN preview with copy button) */}
            <div class="px-3 py-2 border-t border-border-subtle bg-bg-canvas flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="text-[10px] text-text-muted truncate font-mono" title={fullFqbn()}>
                  <span class="text-text-muted">FQBN: </span>
                  <span class="text-text-muted">{fullFqbn()}</span>
                </div>
              </div>

              <div class="flex items-center gap-1 shrink-0">
                <Show when={props.onExportSketchProfile}>
                  <button
                    type="button"
                    onClick={() => {
                      props.onExportSketchProfile?.();
                      setIsOpen(false);
                    }}
                    disabled={props.canExportSketchProfile === false}
                    class="p-1 rounded hover:bg-bg-hover text-text-muted hover:text-accent-text transition-colors cursor-pointer flex items-center gap-1 text-[10px] disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Export reproducible sketch.yaml profile to sketch folder"
                  >
                    <FileCog size={11} />
                  </button>
                </Show>

                <button
                  type="button"
                  onClick={handleCopyFqbn}
                  class="p-1 rounded hover:bg-bg-hover text-text-muted hover:text-accent-text transition-colors cursor-pointer flex items-center gap-1 text-[10px]"
                  title="Copy full FQBN with options"
                >
                  <Show when={copied()} fallback={<Copy size={11} />}>
                    <Check size={11} class="text-[#10B981]" />
                  </Show>
                </button>
              </div>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  );
};
