import { createEffect, createSignal } from "solid-js";
import {
  deleteAIProvider,
  getAIConfig,
  removeAIProviderKey,
  saveAIProvider,
  setAIAutoFailover,
  testAIProvider,
  type AIConfigResponse,
  type ModelCapabilityProfile,
  type OpenRouterDataCollection,
  type OpenRouterProviderSort,
} from "../../../services/ai";
import { getErrorMessage, isTauri } from "../../../services/utils";
import { invokeCommand } from "../../../services/ipc.ts";
import {
  buildSaveProviderArgs,
  buildTestConnectionArgs,
  defaultOpenRouterFormOptions,
  defaultProviderConnectionForm,
  optionsToFormState,
  resolvePresetFormState,
  type OpenRouterFormOptionsState,
  type ProviderConnectionFormState,
} from "../../../services/ui/providerForm";

export interface UseProviderConfigOptions {
  onSavedNavigateToChat: () => void;
}

export function useProviderConfig(options: UseProviderConfigOptions) {
  const [config, setConfig] = createSignal<AIConfigResponse | null>(null);
  const [selectedPresetId, setSelectedPresetId] = createSignal<string>("groq");
  const [connectionForm, setConnectionForm] = createSignal<ProviderConnectionFormState>(
    defaultProviderConnectionForm()
  );
  const [openRouterOptions, setOpenRouterOptions] = createSignal<OpenRouterFormOptionsState>(
    defaultOpenRouterFormOptions()
  );
  const [showKey, setShowKey] = createSignal<boolean>(false);
  const [isTesting, setIsTesting] = createSignal<boolean>(false);
  const [testResult, setTestResult] = createSignal<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [autoFailover, setAutoFailover] = createSignal<boolean>(true);
  const [providerToDelete, setProviderToDelete] = createSignal<string | null>(null);
  const [resolvedLocalModel, setResolvedLocalModel] = createSignal<string | null>(null);
  const [resolvedLocalCapabilities, setResolvedLocalCapabilities] =
    createSignal<Partial<ModelCapabilityProfile> | null>(null);

  const patchConnection = (patch: Partial<ProviderConnectionFormState>) => {
    setConnectionForm((prev) => ({ ...prev, ...patch }));
  };
  const patchOpenRouter = (patch: Partial<OpenRouterFormOptionsState>) => {
    setOpenRouterOptions((prev) => ({ ...prev, ...patch }));
  };

  const activeProvider = () => {
    const cfg = config();
    if (!cfg || !cfg.activeProviderId) return null;
    return cfg.providers[cfg.activeProviderId] || null;
  };

  let localModelResolveSeq = 0;
  const refreshResolvedLocalModel = async (
    provOverride?: { id?: string; baseUrl?: string; selectedModel?: string } | null
  ): Promise<string | null> => {
    const act = provOverride ?? activeProvider();
    if (!act || act.id !== "lmstudio" || !isTauri()) {
      localModelResolveSeq++;
      setResolvedLocalModel(null);
      setResolvedLocalCapabilities(null);
      return null;
    }
    const seq = ++localModelResolveSeq;
    try {
      const res = await invokeCommand<{
        resolvedModel?: string;
        capabilities?: Partial<ModelCapabilityProfile>;
        cached?: boolean;
      }>("ai_resolve_active_model_profile", {
        providerId: act.id,
        baseUrl: act.baseUrl || "",
        selectedModel: act.selectedModel || "local-model",
      });
      if (seq !== localModelResolveSeq) return null;
      const resolved = res?.resolvedModel?.trim();
      const cap =
        res?.capabilities && typeof res.capabilities === "object" ? res.capabilities : null;
      setResolvedLocalCapabilities(cap);
      if (resolved && resolved !== "local-model") {
        setResolvedLocalModel(resolved);
        return resolved;
      }
      setResolvedLocalModel(null);
      return null;
    } catch {
      if (seq === localModelResolveSeq) {
        setResolvedLocalModel(null);
        setResolvedLocalCapabilities(null);
      }
      return null;
    }
  };

  const refreshConfig = async () => {
    try {
      const cfg = await getAIConfig();
      setConfig(cfg);
      if (cfg.autoFailover !== undefined) {
        setAutoFailover(Boolean(cfg.autoFailover));
      }
      const prov = cfg.activeProviderId ? cfg.providers[cfg.activeProviderId] : undefined;
      if (prov) {
        setSelectedPresetId(prov.id);
        patchConnection({
          selectedModel: prov.selectedModel,
          baseUrl: prov.baseUrl || "",
        });
        void refreshResolvedLocalModel(prov);
      } else {
        void refreshResolvedLocalModel(null);
      }
    } catch (e) {
      console.error("Failed to load AI config", e);
    }
  };

  const handleToggleAutoFailover = async () => {
    const nextVal = !autoFailover();
    setAutoFailover(nextVal);
    try {
      await setAIAutoFailover(nextVal);
    } catch (e) {
      console.error("Failed to save auto-failover setting", e);
    }
  };

  const resetProviderOptionsForm = () => {
    const mapped = optionsToFormState(undefined, true);
    patchConnection(mapped.connectionPatch);
    setOpenRouterOptions(mapped.openRouter);
  };

  // When selectedPreset changes, populate sensible defaults
  createEffect(() => {
    const presetId = selectedPresetId();
    const cfg = config();
    if (!cfg) return;

    const preset = cfg.presetProviders.find((p) => p.id === presetId);
    const existing = cfg.providers[presetId];
    const next = resolvePresetFormState(preset, existing);
    if (next) {
      setConnectionForm(next.connection);
      setOpenRouterOptions(next.openRouter);
    }
    setTestResult(null);
  });

  const handleTestConnection = async () => {
    const presetId = selectedPresetId();
    setIsTesting(true);
    setTestResult(null);
    try {
      const preset = config()?.presetProviders.find((p) => p.id === presetId);
      const res = await testAIProvider(
        buildTestConnectionArgs({
          providerId: presetId,
          supportsModelSelection: preset?.supportsModelSelection,
          connection: connectionForm(),
        })
      );
      if (res.success) {
        setTestResult({
          type: "success",
          message: res.message || `Connected successfully in ${res.latencyMs}ms!`,
        });
        if (presetId === "lmstudio" && activeProvider()?.id === "lmstudio") {
          void refreshResolvedLocalModel();
        }
      } else {
        setTestResult({
          type: "error",
          message: res.error || "Connection test failed. Check key and endpoint.",
        });
      }
    } catch (err: unknown) {
      setTestResult({
        type: "error",
        message: getErrorMessage(err) || "Failed to contact local AI backend daemon.",
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSaveProvider = async () => {
    const presetId = selectedPresetId();
    setIsTesting(true);
    setTestResult(null);
    try {
      const preset = config()?.presetProviders.find((p) => p.id === presetId);
      const res = await saveAIProvider(
        buildSaveProviderArgs({
          providerId: presetId,
          supportsModelSelection: preset?.supportsModelSelection,
          connection: connectionForm(),
          openRouter: openRouterOptions(),
        })
      );
      if (res.success) {
        await refreshConfig();
        setTestResult({
          type: "success",
          message: "Provider connected and saved as active!",
        });
        setTimeout(() => {
          options.onSavedNavigateToChat();
        }, 800);
      }
    } catch (err: unknown) {
      setTestResult({
        type: "error",
        message: getErrorMessage(err) || "Failed to save provider config.",
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleAddKey = async () => {
    const key = connectionForm().apiKey.trim();
    if (!key) return;
    const presetId = selectedPresetId();
    setIsTesting(true);
    setTestResult(null);
    try {
      const res = await saveAIProvider({
        providerId: presetId,
        addKey: key,
        makeActive: false,
      });
      if (res.success) {
        patchConnection({ apiKey: "" });
        await refreshConfig();
        setTestResult({
          type: "success",
          message: "API key added to auto-failover pool!",
        });
        setTimeout(() => setTestResult(null), 3000);
      }
    } catch (err: unknown) {
      setTestResult({
        type: "error",
        message: getErrorMessage(err) || "Failed to add API key to pool.",
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleRemoveKey = async (providerId: string, keyIndex: number) => {
    try {
      const res = await removeAIProviderKey(providerId, keyIndex);
      if (res.success) {
        await refreshConfig();
        setTestResult({
          type: "success",
          message: "API key removed from pool.",
        });
        setTimeout(() => setTestResult(null), 2500);
      }
    } catch (err: unknown) {
      console.error("Failed to remove key:", err);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    try {
      await deleteAIProvider(id);
      await refreshConfig();
      setTestResult({
        type: "success",
        message: `Credentials for ${id} removed successfully.`,
      });
      setTimeout(() => setTestResult(null), 3000);
    } catch (e: unknown) {
      console.error(e);
      setTestResult({
        type: "error",
        message: getErrorMessage(e) || "Failed to remove credentials",
      });
    }
  };

  return {
    config,
    selectedPresetId,
    setSelectedPresetId,
    connectionForm,
    patchConnection,
    openRouterOptions,
    patchOpenRouter,
    apiKeyInput: () => connectionForm().apiKey,
    setApiKeyInput: (apiKey: string) => patchConnection({ apiKey }),
    baseUrlInput: () => connectionForm().baseUrl,
    setBaseUrlInput: (baseUrl: string) => patchConnection({ baseUrl }),
    selectedModelInput: () => connectionForm().selectedModel,
    setSelectedModelInput: (selectedModel: string) => patchConnection({ selectedModel }),
    providerEnabledInput: () => connectionForm().enabled,
    setProviderEnabledInput: (enabled: boolean) => patchConnection({ enabled }),
    temperatureInput: () => connectionForm().temperature,
    setTemperatureInput: (temperature: string) => patchConnection({ temperature }),
    maxTokensInput: () => connectionForm().maxTokens,
    setMaxTokensInput: (maxTokens: string) => patchConnection({ maxTokens }),
    openRouterSortInput: () => openRouterOptions().sort,
    setOpenRouterSortInput: (sort: OpenRouterProviderSort) => patchOpenRouter({ sort }),
    openRouterAllowFallbacksInput: () => openRouterOptions().allowFallbacks,
    setOpenRouterAllowFallbacksInput: (allowFallbacks: boolean) =>
      patchOpenRouter({ allowFallbacks }),
    openRouterDataCollectionInput: () => openRouterOptions().dataCollection,
    setOpenRouterDataCollectionInput: (dataCollection: OpenRouterDataCollection) =>
      patchOpenRouter({ dataCollection }),
    openRouterZdrInput: () => openRouterOptions().zdr,
    setOpenRouterZdrInput: (zdr: boolean) => patchOpenRouter({ zdr }),
    openRouterOrderInput: () => openRouterOptions().order,
    setOpenRouterOrderInput: (order: string) => patchOpenRouter({ order }),
    openRouterIgnoreInput: () => openRouterOptions().ignore,
    setOpenRouterIgnoreInput: (ignore: string) => patchOpenRouter({ ignore }),
    openRouterFallbackModelsInput: () => openRouterOptions().fallbackModels,
    setOpenRouterFallbackModelsInput: (fallbackModels: string) =>
      patchOpenRouter({ fallbackModels }),
    openRouterSiteUrlInput: () => openRouterOptions().siteUrl,
    setOpenRouterSiteUrlInput: (siteUrl: string) => patchOpenRouter({ siteUrl }),
    openRouterAppNameInput: () => openRouterOptions().appName,
    setOpenRouterAppNameInput: (appName: string) => patchOpenRouter({ appName }),
    showKey,
    setShowKey,
    isTesting,
    testResult,
    autoFailover,
    providerToDelete,
    setProviderToDelete,
    resolvedLocalModel,
    resolvedLocalCapabilities,
    activeProvider,
    refreshResolvedLocalModel,
    refreshConfig,
    handleToggleAutoFailover,
    resetProviderOptionsForm,
    handleTestConnection,
    handleSaveProvider,
    handleAddKey,
    handleRemoveKey,
    handleConfirmDelete,
  };
}
