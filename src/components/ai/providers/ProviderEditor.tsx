import { Component, For, Show } from "solid-js";
import {
  ChevronDown,
  Eye,
  EyeOff,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-solid";
import type { AIProviderPreset } from "../../../services/ai";
import { getProviderLocality } from "../../../services/aiRetryHelper";
import type { AIProvidersViewProps } from "../AIProvidersView";
import { ModelPullPanel } from "./ModelPullPanel";
import { OpenRouterOptionsSection } from "./OpenRouterOptionsSection";

export interface ProviderEditorProps {
  preset: AIProviderPreset;
  isSaved: boolean;
  isActive: boolean;
  savedKeysList: string[];
  showAdvancedOptions: boolean;
  hasCustomOptions: boolean;
  isOpenRouter: boolean;
  viewProps: AIProvidersViewProps;
  onToggleAdvancedOptions: () => void;
}

const SwitchToggle: Component<{
  checked: boolean;
  title?: string;
  onToggle: () => void;
}> = (props) => (
  <button
    type="button"
    role="switch"
    aria-checked={props.checked}
    onClick={() => props.onToggle()}
    class={`relative inline-flex h-4 w-7 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus-visible:outline-none ${
      props.checked ? "bg-accent" : "bg-bg-hover"
    }`}
    title={props.title}
  >
    <span
      class={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-bg-deep shadow transition duration-200 ease-in-out ${
        props.checked ? "translate-x-3" : "translate-x-0"
      }`}
    />
  </button>
);

export const ProviderEditor: Component<ProviderEditorProps> = (props) => {
  const vp = () => props.viewProps;
  const inputCls =
    "w-full bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent rounded-lg px-2 py-1 text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none font-mono transition-colors";

  return (
    <div class="pt-3 border-t border-border-subtle space-y-3">
      <div class="flex items-center justify-between pb-1.5">
        <div class="flex items-center gap-2">
          <span class="text-xs font-semibold text-text-primary">{props.preset.name}</span>
          <Show when={props.isActive}>
            <span class="text-[10px] text-text-muted font-medium">Active</span>
          </Show>
        </div>

        <Show when={props.isSaved}>
          <Show
            when={vp().providerToDelete === props.preset.id}
            fallback={
              <button
                type="button"
                onClick={() => vp().onSetProviderToDelete(props.preset.id)}
                class="text-[10px] text-text-muted hover:text-[#EF4444] transition-colors cursor-pointer"
              >
                Remove
              </button>
            }
          >
            <div class="flex items-center gap-1.5 fc-popover-enter">
              <button
                type="button"
                onClick={() => {
                  vp().onConfirmDelete(props.preset.id);
                  vp().onSetProviderToDelete(null);
                }}
                class="px-2 py-0.5 rounded bg-[#EF4444] hover:bg-[#DC2626] text-white text-[10px] font-semibold transition-colors cursor-pointer"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => vp().onSetProviderToDelete(null)}
                class="px-1.5 py-0.5 rounded bg-bg-hover hover:bg-border-strong text-text-muted text-[10px] transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </Show>
        </Show>
      </div>

      {/* API Keys & Auto-Failover Pool */}
      <Show when={props.preset.requiresKey}>
        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-1.5">
              <label class="text-[10px] text-text-muted font-sans font-medium">
                API Keys {props.savedKeysList.length > 0 ? `(${props.savedKeysList.length})` : ""}
              </label>
              <Show when={props.savedKeysList.length > 1}>
                <span
                  class="text-[10px] text-text-muted font-medium"
                  title="Auto-failover will rotate across all keys on rate limits (429)"
                >
                  Failover Pool Active
                </span>
              </Show>
            </div>
            <Show when={props.preset.keyUrl}>
              <a
                href={props.preset.keyUrl}
                target="_blank"
                rel="noreferrer"
                class="text-[10px] text-accent-text hover:underline"
              >
                Get Key ↗
              </a>
            </Show>
          </div>

          <Show when={props.savedKeysList.length > 0}>
            <div class="space-y-1">
              <For each={props.savedKeysList}>
                {(maskedKey, idx) => (
                  <div class="flex items-center justify-between px-2.5 py-1.5 rounded-md bg-bg-elevated text-xs">
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="text-[9px] px-1.5 py-0.5 rounded bg-bg-hover text-text-muted font-mono shrink-0">
                        {idx() === 0 ? "Key 1 (Primary)" : `Key ${idx() + 1}`}
                      </span>
                      <span class="font-mono text-[11px] text-text-primary truncate">
                        {maskedKey}
                      </span>
                    </div>
                    <Show when={vp().onRemoveKey}>
                      <button
                        type="button"
                        onClick={() => vp().onRemoveKey?.(props.preset.id, idx())}
                        class="p-1 rounded hover:bg-bg-hover text-text-muted hover:text-[#EF4444] transition-colors ml-1 shrink-0 cursor-pointer"
                        title="Remove this key from pool"
                      >
                        <Trash2 size={11} />
                      </button>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <div class="flex items-center gap-1.5">
            <div class="relative flex-1 flex items-center">
              <input
                type={vp().showKey ? "text" : "password"}
                value={vp().apiKeyInput}
                onInput={(e) => vp().onApiKeyInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && vp().apiKeyInput.trim() && vp().onAddKey) {
                    e.preventDefault();
                    vp().onAddKey?.();
                  }
                }}
                placeholder={
                  props.savedKeysList.length > 0
                    ? "Paste additional key for failover..."
                    : props.preset.keyPlaceholder || "Enter API key"
                }
                class="w-full bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent rounded-lg px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-placeholder focus:outline-none font-mono pr-7 transition-colors"
              />
              <button
                type="button"
                onClick={vp().onToggleShowKey}
                class="absolute right-2 text-text-muted hover:text-text-primary cursor-pointer"
              >
                <Show when={vp().showKey} fallback={<Eye size={12} />}>
                  <EyeOff size={12} />
                </Show>
              </button>
            </div>

            <Show when={vp().apiKeyInput.trim() && vp().onAddKey}>
              <button
                type="button"
                onClick={() => vp().onAddKey?.()}
                class="px-2.5 py-1.5 rounded-lg bg-bg-hover hover:bg-border-strong text-text-primary text-xs font-medium transition-colors shrink-0 flex items-center gap-1 cursor-pointer"
                title="Add key to failover pool"
              >
                <Plus size={12} />
                <span>Add Key</span>
              </button>
            </Show>
          </div>

          <Show when={props.savedKeysList.length > 1}>
            <div
              class="flex items-center gap-1.5 text-[10px] text-text-muted"
              title="Automatically rotates keys on rate limit (429) errors"
            >
              <ShieldCheck size={11} class="shrink-0" />
              <span>Auto-failover active ({props.savedKeysList.length} keys)</span>
            </div>
          </Show>
        </div>
      </Show>

      {/* Base URL */}
      <div class="space-y-1">
        <label class="text-[10px] text-text-muted font-sans">Base URL</label>
        <input
          type="text"
          value={vp().baseUrlInput}
          onInput={(e) => vp().onBaseUrlInput(e.currentTarget.value)}
          placeholder={props.preset.defaultBaseUrl}
          class="w-full bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent rounded-lg px-2.5 py-1.5 text-text-primary placeholder:text-text-placeholder focus:outline-none font-mono text-[11px] transition-colors"
        />
      </div>

      {/* Model Selection */}
      <ModelPullPanel
        preset={props.preset}
        selectedModelInput={vp().selectedModelInput}
        isPullingModels={vp().isPullingModels}
        pullStatusNotice={vp().pullStatusNotice}
        currentTopModels={vp().currentTopModels}
        currentAllModels={vp().currentAllModels}
        onSelectedModelInput={vp().onSelectedModelInput}
        onPullModels={vp().onPullModels}
      />

      {/* Provider & Request Configuration Options */}
      <div class="rounded-lg border border-border-subtle bg-bg-elevated/50 overflow-hidden">
        <button
          type="button"
          onClick={() => props.onToggleAdvancedOptions()}
          aria-expanded={props.showAdvancedOptions}
          class="w-full px-2.5 py-2 flex items-center justify-between text-left hover:bg-bg-hover/60 transition-colors cursor-pointer"
        >
          <div class="flex items-center gap-1.5 min-w-0">
            <SlidersHorizontal size={11} class="text-text-muted shrink-0" />
            <span class="text-[11px] font-medium text-text-primary">Configuration Options</span>
            <Show when={props.hasCustomOptions}>
              <span class="text-[9px] px-1.5 py-0.5 rounded bg-accent-tint text-accent-text font-medium">
                Custom
              </span>
            </Show>
          </div>
          <ChevronDown
            size={12}
            class={`text-text-muted transition-transform duration-150 shrink-0 ${
              props.showAdvancedOptions ? "rotate-180" : ""
            }`}
          />
        </button>

        <Show when={props.showAdvancedOptions}>
          <div class="px-2.5 pb-2.5 pt-2 border-t border-border-subtle space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div>
                <div class="text-[11px] font-medium text-text-primary">
                  Include in Auto-Failover
                </div>
                <div class="text-[10px] text-text-muted">
                  {getProviderLocality(
                    props.preset.id,
                    vp().baseUrlInput || props.preset.defaultBaseUrl
                  ) === "local"
                    ? "Local-only backup (never receives cloud failover traffic)"
                    : "Allow switching to this cloud backup on rate limits"}
                </div>
              </div>
              <SwitchToggle
                checked={vp().providerEnabledInput}
                title={
                  vp().providerEnabledInput ? "Enabled for failover" : "Excluded from failover"
                }
                onToggle={() => vp().onProviderEnabledInput(!vp().providerEnabledInput)}
              />
            </div>

            <div class="grid grid-cols-2 gap-2">
              <div class="space-y-1">
                <label class="text-[10px] text-text-muted font-sans block">Temperature</label>
                <input
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  value={vp().temperatureInput}
                  onInput={(e) => vp().onTemperatureInput(e.currentTarget.value)}
                  placeholder="Auto"
                  class={inputCls}
                />
              </div>
              <div class="space-y-1">
                <label class="text-[10px] text-text-muted font-sans block">Max Output Tokens</label>
                <input
                  type="number"
                  min={128}
                  max={128000}
                  step={256}
                  value={vp().maxTokensInput}
                  onInput={(e) => vp().onMaxTokensInput(e.currentTarget.value)}
                  placeholder="Auto"
                  class={inputCls}
                />
              </div>
            </div>

            <Show when={props.isOpenRouter}>
              <OpenRouterOptionsSection
                viewProps={vp()}
                inputCls={inputCls}
                switchToggle={SwitchToggle}
              />
            </Show>

            <Show when={props.hasCustomOptions}>
              <div class="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => vp().onResetProviderOptions()}
                  class="inline-flex items-center gap-1 text-[10px] text-text-muted hover:text-text-primary transition-colors cursor-pointer"
                >
                  <RotateCcw size={10} />
                  <span>Reset options</span>
                </button>
              </div>
            </Show>
          </div>
        </Show>
      </div>

      {/* Test Feedback Notice */}
      <Show when={vp().testResult}>
        <div
          class={`text-[10px] leading-tight ${
            vp().testResult!.type === "success" ? "text-success-text" : "text-danger-text"
          }`}
        >
          <span class="break-all">{vp().testResult!.message}</span>
        </div>
      </Show>

      {/* Buttons: Test & Save */}
      <div class="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => vp().onTestConnection()}
          disabled={vp().isTesting}
          class="px-3 py-1.5 rounded-lg bg-bg-hover hover:bg-border-strong text-text-primary text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
        >
          {vp().isTesting ? "Testing..." : "Test"}
        </button>
        <button
          type="button"
          onClick={() => vp().onSaveProvider()}
          disabled={vp().isTesting}
          class="flex-1 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs transition-colors disabled:opacity-50 cursor-pointer"
        >
          Connect & Save
        </button>
        <Show when={props.isSaved && !props.isActive}>
          <button
            type="button"
            onClick={() => vp().onSetActive(props.preset.id)}
            class="px-3 py-1.5 rounded-lg bg-bg-hover hover:bg-border-strong text-text-primary text-xs font-medium transition-colors cursor-pointer"
            title="Activate this provider"
          >
            Use
          </button>
        </Show>
      </div>
    </div>
  );
};
