import { Component, For, Show } from "solid-js";
import type { AIProviderPreset, TopModelItem } from "../../../services/ai";
import { normalizeModelId } from "../../../services/ui/providerForm";
import { SelectMenu, type SelectOption } from "../../ui/SelectMenu";
import { SkeletonBar } from "../../ui/Skeletons";

export interface ModelPullPanelProps {
  preset: AIProviderPreset;
  selectedModelInput: string;
  isPullingModels: boolean;
  pullStatusNotice: string | null;
  currentTopModels: TopModelItem[];
  currentAllModels: string[];
  onSelectedModelInput: (val: string) => void;
  onPullModels: (id: string) => void;
}

export const ModelPullPanel: Component<ModelPullPanelProps> = (props) => {
  return (
    <Show
      when={props.preset.supportsModelSelection !== false}
      fallback={
        <div class="px-2.5 py-2 rounded-lg bg-bg-elevated/60 border border-border-subtle text-[11px] text-text-muted leading-snug">
          Active model is managed directly in {props.preset.name}.
        </div>
      }
    >
      <div class="space-y-1.5 pt-1">
        <div class="flex items-center justify-between">
          <label class="text-[10px] text-text-muted font-sans font-medium">
            Models
          </label>
          <button
            type="button"
            onClick={() => props.onPullModels(props.preset.id)}
            disabled={props.isPullingModels}
            class="text-[10px] text-accent-text hover:underline cursor-pointer disabled:opacity-50"
          >
            {props.isPullingModels ? "Fetching..." : "Fetch Models"}
          </button>
        </div>

        <Show when={props.pullStatusNotice}>
          <div class="text-[10px] text-text-muted font-sans">
            {props.pullStatusNotice}
          </div>
        </Show>

        {/* Top Model Selection Cards */}
        <div class="grid grid-cols-1 gap-1.5">
          <For each={props.currentTopModels}>
            {(tm) => {
              const isChosen = () =>
                normalizeModelId(props.selectedModelInput) === normalizeModelId(tm.id);
              return (
                <button
                  type="button"
                  onClick={() => props.onSelectedModelInput(normalizeModelId(tm.id))}
                  class={`px-2.5 py-1.5 rounded-lg text-left border transition-colors duration-150 ease-out cursor-pointer flex items-center justify-between ${
                    isChosen()
                      ? "bg-bg-hover border-border-strong text-text-primary"
                      : "bg-bg-canvas border-border-subtle text-text-muted hover:border-border-strong hover:text-text-primary"
                  }`}
                >
                  <span class="font-sans font-medium text-xs text-text-primary">
                    {tm.name}
                  </span>
                  <span class="text-[10px] text-text-muted font-medium">
                    {tm.tag}
                  </span>
                </button>
              );
            }}
          </For>
        </div>

        {/* Dropdown for All Available Models */}
        <div class="pt-1">
          <label class="text-[10px] text-text-muted font-sans block mb-1">
            More Models ({props.currentAllModels.length})
          </label>
          <Show
            when={!props.isPullingModels}
            fallback={<SkeletonBar class="h-8 w-full rounded-lg" />}
          >
            <SelectMenu
              value={normalizeModelId(props.selectedModelInput)}
              options={(() => {
                const current = normalizeModelId(props.selectedModelInput);
                const list: SelectOption[] = [];
                if (current && !props.currentAllModels.includes(current)) {
                  list.push({ value: current, label: current, badge: "custom" });
                }
                for (const model of props.currentAllModels) {
                  list.push({ value: model, label: model });
                }
                return list;
              })()}
              onChange={(val) => props.onSelectedModelInput(normalizeModelId(val))}
              searchPlaceholder="Filter models..."
              monospace
              minMenuWidth={240}
              ariaLabel="More Models"
            />
          </Show>
        </div>

        {/* Direct / Custom Model ID Input */}
        <div class="pt-1 space-y-1">
          <label class="text-[10px] text-text-muted font-sans block">
            Custom Model ID
          </label>
          <input
            type="text"
            value={normalizeModelId(props.selectedModelInput)}
            onInput={(e) => props.onSelectedModelInput(normalizeModelId(e.currentTarget.value))}
            placeholder={props.preset.defaultModel || "e.g. anthropic/claude-sonnet-4"}
            class="w-full bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent rounded-lg px-2.5 py-1.5 text-text-primary placeholder:text-text-placeholder focus:outline-none font-mono text-[11px] transition-colors"
          />
        </div>
      </div>
    </Show>
  );
};
