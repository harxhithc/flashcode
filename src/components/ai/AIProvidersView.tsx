import { Component, Show } from "solid-js";
import { ShieldCheck } from "lucide-solid";
import type {
  AIConfigResponse,
  OpenRouterDataCollection,
  OpenRouterProviderSort,
  TopModelItem,
} from "../../services/ai";
import { ProvidersSkeleton } from "../ui/Skeletons";
import { useGovernancePolicy } from "../../services/policy";
import { useProviderForm } from "./providers/useProviderForm";
import { ProviderList } from "./providers/ProviderList";
import { ProviderEditor } from "./providers/ProviderEditor";

export interface AIProvidersViewProps {
  config: AIConfigResponse | null;
  selectedPresetId: string;
  onSelectPresetId: (id: string) => void;
  autoFailover: boolean;
  onToggleAutoFailover: () => void;
  apiKeyInput: string;
  onApiKeyInput: (val: string) => void;
  onAddKey?: () => void;
  onRemoveKey?: (providerId: string, keyIndex: number) => void;
  baseUrlInput: string;
  onBaseUrlInput: (val: string) => void;
  selectedModelInput: string;
  onSelectedModelInput: (val: string) => void;
  providerEnabledInput: boolean;
  onProviderEnabledInput: (val: boolean) => void;
  temperatureInput: string;
  onTemperatureInput: (val: string) => void;
  maxTokensInput: string;
  onMaxTokensInput: (val: string) => void;
  openRouterSortInput: OpenRouterProviderSort;
  onOpenRouterSortInput: (val: OpenRouterProviderSort) => void;
  openRouterAllowFallbacksInput: boolean;
  onOpenRouterAllowFallbacksInput: (val: boolean) => void;
  openRouterDataCollectionInput: OpenRouterDataCollection;
  onOpenRouterDataCollectionInput: (val: OpenRouterDataCollection) => void;
  openRouterZdrInput: boolean;
  onOpenRouterZdrInput: (val: boolean) => void;
  openRouterOrderInput: string;
  onOpenRouterOrderInput: (val: string) => void;
  openRouterIgnoreInput: string;
  onOpenRouterIgnoreInput: (val: string) => void;
  openRouterFallbackModelsInput: string;
  onOpenRouterFallbackModelsInput: (val: string) => void;
  openRouterSiteUrlInput: string;
  onOpenRouterSiteUrlInput: (val: string) => void;
  openRouterAppNameInput: string;
  onOpenRouterAppNameInput: (val: string) => void;
  onResetProviderOptions: () => void;
  showKey: boolean;
  onToggleShowKey: () => void;
  isTesting: boolean;
  testResult: { type: "success" | "error"; message: string } | null;
  isPullingModels: boolean;
  pullStatusNotice: string | null;
  currentTopModels: TopModelItem[];
  currentAllModels: string[];
  providerToDelete: string | null;
  onSetProviderToDelete: (id: string | null) => void;
  onConfirmDelete: (id: string) => void;
  onPullModels: (id: string) => void;
  onTestConnection: () => void;
  onSaveProvider: () => void;
  onSetActive: (id: string) => void;
  onBackToChat: () => void;
}

export const AIProvidersView: Component<AIProvidersViewProps> = (props) => {
  const governancePolicy = useGovernancePolicy();
  const form = useProviderForm(props);

  return (
    <div class="flex-1 p-3 overflow-y-auto overscroll-contain no-scrollbar space-y-3">
      {/* Header */}
      <div class="flex items-center justify-between">
        <div class="text-xs font-semibold text-text-primary tracking-wide">Providers</div>
        <Show when={governancePolicy().airGappedMode}>
          <span
            class="flex items-center gap-1 text-[10px] text-text-muted"
            title="Enterprise Air-Gapped Policy blocks external cloud LLM endpoints"
          >
            <ShieldCheck size={11} />
            <span>Air-Gapped (Local Only)</span>
          </span>
        </Show>
      </div>

      {/* Auto-Failover Setting */}
      <div class="px-1 py-1.5 flex items-center justify-between gap-2">
        <div>
          <div class="text-xs font-medium text-text-primary">Auto-Failover</div>
          <div class="text-[10px] text-text-muted">
            Switch between cloud backups on rate limits or outages (never switches to local)
          </div>
        </div>
        <button
          type="button"
          onClick={props.onToggleAutoFailover}
          class={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus-visible:outline-none ${
            props.autoFailover ? "bg-accent" : "bg-bg-hover"
          }`}
          title={props.autoFailover ? "Auto-failover enabled" : "Auto-failover disabled"}
        >
          <span
            class={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-bg-deep shadow-lg ring-0 transition duration-200 ease-in-out ${
              props.autoFailover ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {/* Provider Grid & Active Provider Editor */}
      <Show when={Boolean(props.config)} fallback={<ProvidersSkeleton />}>
        <ProviderList
          config={props.config}
          cloudPresets={form.cloudPresets()}
          localPresets={form.localPresets()}
          selectedPresetId={props.selectedPresetId}
          governancePolicy={governancePolicy()}
          onSelectPresetId={props.onSelectPresetId}
        />

        <Show when={form.selectedPreset()}>
          {(preset) => (
            <ProviderEditor
              preset={preset()}
              isSaved={form.isSaved(preset().id)}
              isActive={form.isActive(preset().id)}
              savedKeysList={form.savedKeysList(preset().id)}
              showAdvancedOptions={form.showAdvancedOptions()}
              hasCustomOptions={form.hasCustomOptions()}
              isOpenRouter={form.isOpenRouter(preset().id)}
              viewProps={props}
              onToggleAdvancedOptions={() =>
                form.setShowAdvancedOptions(!form.showAdvancedOptions())
              }
            />
          )}
        </Show>
      </Show>

      {/* Back Button */}
      <button
        type="button"
        onClick={props.onBackToChat}
        class="w-full py-1.5 rounded-lg bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary text-xs font-medium transition-colors cursor-pointer"
      >
        Back to Chat
      </button>
    </div>
  );
};
