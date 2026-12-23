import { Component, For, Show } from "solid-js";
import type { AIConfigResponse, AIProviderPreset } from "../../../services/ai";
import { isEndpointAllowedByPolicy, type GovernancePolicy } from "../../../services/policy";

export interface ProviderListProps {
  config: AIConfigResponse | null;
  cloudPresets: AIProviderPreset[];
  localPresets: AIProviderPreset[];
  selectedPresetId: string;
  governancePolicy: GovernancePolicy;
  onSelectPresetId: (id: string) => void;
}

export const ProviderList: Component<ProviderListProps> = (props) => {
  const renderPresetCard = (preset: AIProviderPreset) => {
    const isSelected = () => props.selectedPresetId === preset.id;
    const isSaved = () => Boolean(props.config?.providers[preset.id]);
    const isActive = () => props.config?.activeProviderId === preset.id;
    const blockedByPolicy = () =>
      props.governancePolicy.airGappedMode &&
      !isEndpointAllowedByPolicy(preset.defaultBaseUrl, props.governancePolicy);

    return (
      <button
        onClick={() => {
          if (!blockedByPolicy()) props.onSelectPresetId(preset.id);
        }}
        disabled={blockedByPolicy()}
        title={
          blockedByPolicy()
            ? "Blocked by Enterprise Air-Gapped Mode (local-only endpoints permitted)"
            : preset.name
        }
        class={`px-3 py-2 rounded-lg text-left border transition-colors duration-150 ease-out flex flex-col justify-between min-h-[50px] ${
          blockedByPolicy()
            ? "opacity-40 cursor-not-allowed bg-bg-surface border-border-subtle text-text-muted"
            : isSelected()
              ? "cursor-pointer bg-bg-hover border-accent text-text-primary"
              : "cursor-pointer bg-bg-elevated border-border-subtle text-text-secondary hover:border-border-strong hover:bg-bg-elevated"
        }`}
      >
        <div class="flex items-center justify-between w-full">
          <span class="font-sans font-medium text-xs text-text-primary truncate">
            {preset.name}
          </span>
          <Show when={isActive()}>
            <span class="w-1.5 h-1.5 rounded-full bg-success shrink-0" title="Active" />
          </Show>
        </div>
        <div class="text-[10px] text-text-muted mt-1">
          {(() => {
            const prov = props.config?.providers[preset.id];
            const keyCount = prov?.keyCount || (prov?.hasKey ? 1 : 0);
            const countLabel = keyCount > 1 ? ` (${keyCount} keys)` : "";
            if (isActive()) return `Active${countLabel}`;
            if (isSaved() && prov?.enabled === false) return `Paused${countLabel}`;
            if (isSaved()) return `Configured${countLabel}`;
            return preset.requiresKey ? "Key required" : "Local";
          })()}
        </div>
      </button>
    );
  };

  return (
    <div class="space-y-3">
      <Show when={props.cloudPresets.length > 0}>
        <div class="space-y-1.5">
          <div class="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
            Cloud Providers
          </div>
          <div class="grid grid-cols-2 gap-2">
            <For each={props.cloudPresets}>{(preset) => renderPresetCard(preset)}</For>
          </div>
        </div>
      </Show>

      <Show when={props.localPresets.length > 0}>
        <div class="space-y-1.5">
          <div class="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
            Local Runtimes
          </div>
          <div class="grid grid-cols-2 gap-2">
            <For each={props.localPresets}>{(preset) => renderPresetCard(preset)}</For>
          </div>
        </div>
      </Show>
    </div>
  );
};
