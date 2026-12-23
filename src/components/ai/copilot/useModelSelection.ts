import { createSignal } from "solid-js";
import {
  getModelCapabilityProfile,
  pullAIModels,
  saveAIProvider,
  selectCompatibleSwitchTargets,
  setActiveAIProvider,
  type AIConfigResponse,
  type ModelCapabilityProfile,
  type TopModelItem,
} from "../../../services/ai";
import { getErrorMessage } from "../../../services/utils";
import { formatActiveModelDisplayName } from "../../../services/ui/providerForm";
import type { AgentMessageMeta } from "../types";

export interface UseModelSelectionOptions {
  config: () => AIConfigResponse | null;
  activeProvider: () => AIConfigResponse["providers"][string] | null;
  selectedPresetId: () => string;
  apiKeyInput: () => string;
  baseUrlInput: () => string;
  selectedModelInput: () => string;
  setSelectedModelInput: (val: string) => void;
  resolvedLocalModel: () => string | null;
  resolvedLocalCapabilities: () => Partial<ModelCapabilityProfile> | null;
  agentMessageMeta: () => Record<string, AgentMessageMeta>;
  refreshConfig: () => Promise<void>;
  onSwitchToChat: () => void;
}

export function useModelSelection(options: UseModelSelectionOptions) {
  const [showModelDropdown, setShowModelDropdown] = createSignal<boolean>(false);
  const [isPullingModels, setIsPullingModels] = createSignal<boolean>(false);
  const [pullStatusNotice, setPullStatusNotice] = createSignal<string | null>(null);
  const [pulledModelsData, setPulledModelsData] = createSignal<
    Record<string, { topModels: TopModelItem[]; allModels: string[] }>
  >({});

  const activeModelDisplayName = () => {
    const act = options.activeProvider();
    const preset = act
      ? options.config()?.presetProviders.find((p) => p.id === act.id)
      : undefined;
    return formatActiveModelDisplayName(
      act,
      options.resolvedLocalModel(),
      preset?.supportsModelSelection
    );
  };

  const activeSupportsThinkingToggle = () => {
    const prov = options.activeProvider();
    const provId = options.config()?.activeProviderId || "";
    const modelName =
      provId === "lmstudio" && options.resolvedLocalModel()
        ? options.resolvedLocalModel()!
        : prov?.selectedModel || "";
    if (!provId || !modelName) return false;
    if (
      provId === "lmstudio" &&
      typeof options.resolvedLocalCapabilities()?.supportsThinkingToggle === "boolean"
    ) {
      return options.resolvedLocalCapabilities()!.supportsThinkingToggle!;
    }
    return getModelCapabilityProfile(provId, modelName, prov?.baseUrl || "").supportsThinkingToggle;
  };

  const isSmallModelMode = () => {
    const prov = options.activeProvider();
    const provId = options.config()?.activeProviderId || "";
    const modelName =
      provId === "lmstudio" && options.resolvedLocalModel()
        ? options.resolvedLocalModel()!
        : prov?.selectedModel || "";
    if (!provId || !modelName) return false;
    const baseCap = getModelCapabilityProfile(provId, modelName, prov?.baseUrl || "");
    if (
      provId === "lmstudio" &&
      typeof options.resolvedLocalCapabilities()?.smallModelMode === "boolean"
    ) {
      return options.resolvedLocalCapabilities()!.smallModelMode!;
    }
    return baseCap.smallModelMode;
  };

  const handleSetActive = async (id: string) => {
    try {
      await setActiveAIProvider(id);
      await options.refreshConfig();
      setShowModelDropdown(false);
      options.onSwitchToChat();
    } catch (e) {
      console.error(e);
    }
  };

  const currentTopModels = () => {
    const pId = options.selectedPresetId();
    const pulled = pulledModelsData()[pId];
    if (pulled && pulled.topModels && pulled.topModels.length > 0) {
      return pulled.topModels;
    }
    const preset = options.config()?.presetProviders.find((p) => p.id === pId);
    return preset?.topModels || [];
  };

  const currentAllModels = () => {
    const pId = options.selectedPresetId();
    const pulled = pulledModelsData()[pId];
    if (pulled && pulled.allModels && pulled.allModels.length > 0) {
      return pulled.allModels;
    }
    const preset = options.config()?.presetProviders.find((p) => p.id === pId);
    return preset?.models || [];
  };

  const currentActiveTopModels = () => {
    const act = options.activeProvider();
    if (!act) return [];
    const pulled = pulledModelsData()[act.id];
    if (pulled && pulled.topModels && pulled.topModels.length > 0) {
      return pulled.topModels;
    }
    const preset = options.config()?.presetProviders.find((p) => p.id === act.id);
    return preset?.topModels || [];
  };

  const switchTargetsFor = (msgId: string) => {
    const meta = options.agentMessageMeta()[msgId];
    const messages = meta?.historyMessages ?? [];
    if (messages.length === 0) return [];
    const providers = Object.values(options.config()?.providers || {});
    const candidateModelsByProvider: Record<
      string,
      Array<{ id: string; name?: string | undefined }>
    > = {};
    for (const prov of providers) {
      const pulled = pulledModelsData()[prov.id];
      const preset = options.config()?.presetProviders.find((p) => p.id === prov.id);
      const models =
        pulled?.topModels && pulled.topModels.length > 0
          ? pulled.topModels
          : preset?.topModels && preset.topModels.length > 0
            ? preset.topModels
            : (preset?.models || []).slice(0, 6).map((id) => ({ id, name: id }));
      candidateModelsByProvider[prov.id] = models.map((model) => ({
        id: model.id,
        name: model.name || model.id,
      }));
    }
    return selectCompatibleSwitchTargets({
      providers: providers.map((prov) => ({
        id: prov.id,
        name: prov.name,
        baseUrl: prov.baseUrl,
        selectedModel: prov.selectedModel,
        enabled: prov.enabled,
      })),
      messages,
      candidateModelsByProvider,
    });
  };

  const handlePullModels = async (providerId: string) => {
    setIsPullingModels(true);
    setPullStatusNotice(null);
    try {
      const trimmedKey = options.apiKeyInput().trim();
      const trimmedUrl = options.baseUrlInput().trim();
      const res = await pullAIModels({
        providerId,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
        ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
      });

      if (res.success) {
        setPulledModelsData((prev) => ({
          ...prev,
          [providerId]: {
            topModels: res.topModels,
            allModels: res.allModels,
          },
        }));

        if (
          !options.selectedModelInput() ||
          options.selectedModelInput() === "mixtral-8x7b-32768" ||
          !res.allModels.includes(options.selectedModelInput())
        ) {
          const firstTop = res.topModels[0];
          if (firstTop) {
            options.setSelectedModelInput(firstTop.id);
          }
        }

        setPullStatusNotice(
          res.message || `Pulled ${res.pulledCount || res.allModels.length} models`
        );
        setTimeout(() => setPullStatusNotice(null), 4000);
      } else {
        setPullStatusNotice(res.error || "Failed to pull live models");
        setTimeout(() => setPullStatusNotice(null), 4000);
      }
    } catch (err: unknown) {
      setPullStatusNotice(getErrorMessage(err) || "Failed to pull live models");
      setTimeout(() => setPullStatusNotice(null), 4000);
    } finally {
      setIsPullingModels(false);
    }
  };

  const handleQuickSwitchModel = async (modelId: string) => {
    const act = options.activeProvider();
    if (!act) return;
    try {
      await saveAIProvider({
        providerId: act.id,
        selectedModel: modelId,
        makeActive: true,
      });
      await options.refreshConfig();
      setShowModelDropdown(false);
    } catch (e) {
      console.error("Failed to switch model", e);
    }
  };

  return {
    showModelDropdown,
    setShowModelDropdown,
    isPullingModels,
    pullStatusNotice,
    activeModelDisplayName,
    activeSupportsThinkingToggle,
    isSmallModelMode,
    currentTopModels,
    currentAllModels,
    currentActiveTopModels,
    switchTargetsFor,
    handleSetActive,
    handlePullModels,
    handleQuickSwitchModel,
  };
}
