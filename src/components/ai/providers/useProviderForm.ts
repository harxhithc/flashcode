import { createSignal } from "solid-js";
import type { AIProviderPreset } from "../../../services/ai";
import { getProviderLocality } from "../../../services/aiRetryHelper";
import {
  hasCustomProviderOptions,
  isOpenRouterEndpoint,
  resolveSavedKeysList,
} from "../../../services/ui/providerForm";
import type { AIProvidersViewProps } from "../AIProvidersView";

export function useProviderForm(props: AIProvidersViewProps) {
  const [showAdvancedOptions, setShowAdvancedOptions] = createSignal(false);

  const hasCustomOptions = () =>
    hasCustomProviderOptions(
      {
        enabled: props.providerEnabledInput,
        temperature: props.temperatureInput,
        maxTokens: props.maxTokensInput,
      },
      {
        sort: props.openRouterSortInput,
        allowFallbacks: props.openRouterAllowFallbacksInput,
        dataCollection: props.openRouterDataCollectionInput,
        zdr: props.openRouterZdrInput,
        order: props.openRouterOrderInput,
        ignore: props.openRouterIgnoreInput,
        fallbackModels: props.openRouterFallbackModelsInput,
        siteUrl: props.openRouterSiteUrlInput,
        appName: props.openRouterAppNameInput,
      }
    );

  const isPresetLocal = (preset: AIProviderPreset) =>
    (preset.locality ?? getProviderLocality(preset.id, preset.defaultBaseUrl)) === "local";

  const cloudPresets = () =>
    (props.config?.presetProviders || []).filter((preset) => !isPresetLocal(preset));

  const localPresets = () =>
    (props.config?.presetProviders || []).filter((preset) => isPresetLocal(preset));

  const selectedPreset = () =>
    props.config?.presetProviders.find((p) => p.id === props.selectedPresetId);

  const isOpenRouter = (presetId: string) =>
    isOpenRouterEndpoint(presetId, props.baseUrlInput);

  const savedKeysList = (providerId: string) =>
    resolveSavedKeysList(props.config?.providers[providerId]);

  const providerRecord = (providerId: string) =>
    props.config?.providers[providerId];

  const isSaved = (providerId: string) =>
    Boolean(props.config?.providers[providerId]);

  const isActive = (providerId: string) =>
    props.config?.activeProviderId === providerId;

  return {
    showAdvancedOptions,
    setShowAdvancedOptions,
    hasCustomOptions,
    cloudPresets,
    localPresets,
    selectedPreset,
    isOpenRouter,
    savedKeysList,
    providerRecord,
    isSaved,
    isActive,
  };
}
