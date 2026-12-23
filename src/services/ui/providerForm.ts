export type FormOpenRouterSort = "default" | "price" | "throughput" | "latency";
export type FormOpenRouterDataCollection = "default" | "allow" | "deny";

export interface ProviderOptionsLike {
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  providerSort?: FormOpenRouterSort | undefined;
  allowFallbacks?: boolean | undefined;
  dataCollection?: FormOpenRouterDataCollection | undefined;
  zdr?: boolean | undefined;
  providerOrder?: string[] | undefined;
  providerIgnore?: string[] | undefined;
  fallbackModels?: string[] | undefined;
  siteUrl?: string | undefined;
  appName?: string | undefined;
}

export interface ProviderConnectionFormState {
  apiKey: string;
  baseUrl: string;
  selectedModel: string;
  enabled: boolean;
  temperature: string;
  maxTokens: string;
}

export interface OpenRouterFormOptionsState {
  sort: FormOpenRouterSort;
  allowFallbacks: boolean;
  dataCollection: FormOpenRouterDataCollection;
  zdr: boolean;
  order: string;
  ignore: string;
  fallbackModels: string;
  siteUrl: string;
  appName: string;
}

export function defaultProviderConnectionForm(): ProviderConnectionFormState {
  return {
    apiKey: "",
    baseUrl: "",
    selectedModel: "",
    enabled: true,
    temperature: "",
    maxTokens: "",
  };
}

export function defaultOpenRouterFormOptions(): OpenRouterFormOptionsState {
  return {
    sort: "default",
    allowFallbacks: true,
    dataCollection: "default",
    zdr: false,
    order: "",
    ignore: "",
    fallbackModels: "",
    siteUrl: "",
    appName: "",
  };
}

export function normalizeModelId(raw: string): string {
  return raw.replace(/^models\//, "");
}

export function parseCommaList(raw: string): string[] | undefined {
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

export function optionsToFormState(
  opts?: ProviderOptionsLike,
  enabled = true
): {
  connectionPatch: Pick<ProviderConnectionFormState, "enabled" | "temperature" | "maxTokens">;
  openRouter: OpenRouterFormOptionsState;
} {
  return {
    connectionPatch: {
      enabled,
      temperature:
        typeof opts?.temperature === "number" && Number.isFinite(opts.temperature)
          ? String(opts.temperature)
          : "",
      maxTokens:
        typeof opts?.maxTokens === "number" && Number.isFinite(opts.maxTokens)
          ? String(opts.maxTokens)
          : "",
    },
    openRouter: {
      sort: opts?.providerSort ?? "default",
      allowFallbacks: opts?.allowFallbacks !== false,
      dataCollection: opts?.dataCollection ?? "default",
      zdr: opts?.zdr === true,
      order: (opts?.providerOrder || []).join(", "),
      ignore: (opts?.providerIgnore || []).join(", "),
      fallbackModels: (opts?.fallbackModels || []).join(", "),
      siteUrl: opts?.siteUrl || "",
      appName: opts?.appName || "",
    },
  };
}

export function buildOptionsFromFormState(
  connection: Pick<ProviderConnectionFormState, "temperature" | "maxTokens">,
  openRouter: OpenRouterFormOptionsState
): ProviderOptionsLike | null {
  const out: ProviderOptionsLike = {};
  const tempRaw = connection.temperature.trim();
  if (tempRaw) {
    const parsed = Number.parseFloat(tempRaw);
    if (Number.isFinite(parsed)) {
      out.temperature = parsed;
    }
  }
  const maxTokRaw = connection.maxTokens.trim();
  if (maxTokRaw) {
    const parsed = Number.parseInt(maxTokRaw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      out.maxTokens = parsed;
    }
  }
  if (openRouter.sort !== "default") out.providerSort = openRouter.sort;
  if (!openRouter.allowFallbacks) out.allowFallbacks = false;
  if (openRouter.dataCollection !== "default") out.dataCollection = openRouter.dataCollection;
  if (openRouter.zdr) out.zdr = true;
  const order = parseCommaList(openRouter.order);
  if (order) out.providerOrder = order;
  const ignore = parseCommaList(openRouter.ignore);
  if (ignore) out.providerIgnore = ignore;
  const fallbacks = parseCommaList(openRouter.fallbackModels);
  if (fallbacks) out.fallbackModels = fallbacks;
  const siteUrl = openRouter.siteUrl.trim();
  if (siteUrl) out.siteUrl = siteUrl;
  const appName = openRouter.appName.trim();
  if (appName) out.appName = appName;
  return Object.keys(out).length > 0 ? out : null;
}

export function hasCustomProviderOptions(
  connection: Pick<ProviderConnectionFormState, "enabled" | "temperature" | "maxTokens">,
  openRouter: OpenRouterFormOptionsState
): boolean {
  return (
    !connection.enabled ||
    Boolean(connection.temperature.trim()) ||
    Boolean(connection.maxTokens.trim()) ||
    openRouter.sort !== "default" ||
    !openRouter.allowFallbacks ||
    openRouter.dataCollection !== "default" ||
    openRouter.zdr ||
    Boolean(openRouter.order.trim()) ||
    Boolean(openRouter.ignore.trim()) ||
    Boolean(openRouter.fallbackModels.trim()) ||
    Boolean(openRouter.siteUrl.trim()) ||
    Boolean(openRouter.appName.trim())
  );
}

export function resolvePresetFormState(
  preset: { defaultModel: string; defaultBaseUrl: string } | undefined,
  existing:
    | {
        selectedModel?: string | undefined;
        baseUrl?: string | undefined;
        options?: ProviderOptionsLike | undefined;
        enabled: boolean;
      }
    | undefined
): {
  connection: ProviderConnectionFormState;
  openRouter: OpenRouterFormOptionsState;
} | null {
  if (existing) {
    const cleanModel = normalizeModelId(existing.selectedModel || "");
    const mapped = optionsToFormState(existing.options, existing.enabled);
    return {
      connection: {
        apiKey: "",
        baseUrl: existing.baseUrl || preset?.defaultBaseUrl || "",
        selectedModel: cleanModel || preset?.defaultModel || "",
        ...mapped.connectionPatch,
      },
      openRouter: mapped.openRouter,
    };
  }
  if (preset) {
    const mapped = optionsToFormState(undefined, true);
    return {
      connection: {
        apiKey: "",
        baseUrl: preset.defaultBaseUrl,
        selectedModel: preset.defaultModel,
        ...mapped.connectionPatch,
      },
      openRouter: mapped.openRouter,
    };
  }
  return null;
}

export function isOpenRouterEndpoint(presetId: string, baseUrl: string): boolean {
  return presetId === "openrouter" || baseUrl.trim().toLowerCase().includes("openrouter.ai");
}

export function resolveSavedKeysList(
  provider:
    | {
        maskedKeys?: string[] | undefined;
        maskedKey?: string | undefined;
      }
    | null
    | undefined
): string[] {
  if (!provider) return [];
  if (Array.isArray(provider.maskedKeys) && provider.maskedKeys.length > 0) {
    return provider.maskedKeys;
  }
  return provider.maskedKey ? [provider.maskedKey] : [];
}

export function buildTestConnectionArgs(params: {
  providerId: string;
  supportsModelSelection?: boolean | undefined;
  connection: Pick<ProviderConnectionFormState, "apiKey" | "baseUrl" | "selectedModel">;
}): {
  providerId: string;
  apiKey: string;
  baseUrl?: string;
  selectedModel?: string;
} {
  const trimmedUrl = params.connection.baseUrl.trim();
  const trimmedModel =
    params.supportsModelSelection === false ? "" : params.connection.selectedModel.trim();
  return {
    providerId: params.providerId,
    apiKey: params.connection.apiKey.trim(),
    ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
    ...(trimmedModel ? { selectedModel: trimmedModel } : {}),
  };
}

export function buildSaveProviderArgs(params: {
  providerId: string;
  supportsModelSelection?: boolean | undefined;
  connection: ProviderConnectionFormState;
  openRouter: OpenRouterFormOptionsState;
}): {
  providerId: string;
  apiKey?: string;
  baseUrl?: string;
  selectedModel?: string;
  enabled: boolean;
  options: ProviderOptionsLike | null;
  makeActive: boolean;
} {
  const trimmedKey = params.connection.apiKey.trim();
  const trimmedUrl = params.connection.baseUrl.trim();
  const trimmedModel =
    params.supportsModelSelection === false ? "" : params.connection.selectedModel.trim();
  return {
    providerId: params.providerId,
    ...(trimmedKey ? { apiKey: trimmedKey } : {}),
    ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
    ...(trimmedModel ? { selectedModel: trimmedModel } : {}),
    enabled: params.connection.enabled,
    options: buildOptionsFromFormState(params.connection, params.openRouter),
    makeActive: true,
  };
}

export function formatActiveModelDisplayName(
  activeProvider: { id: string; name: string; selectedModel?: string | undefined } | null,
  resolvedLocalModel: string | null,
  supportsModelSelection?: boolean | undefined
): string {
  if (!activeProvider) return "Setup AI Provider";
  if (activeProvider.id === "lmstudio" && resolvedLocalModel) {
    const shortResolved = resolvedLocalModel.split("/").pop() || resolvedLocalModel;
    return `${activeProvider.name} • ${shortResolved}`;
  }
  if (supportsModelSelection === false) return activeProvider.name;
  const raw = normalizeModelId(activeProvider.selectedModel || "");
  if (raw === "openai/gpt-oss-20b") return `${activeProvider.name} • GPT-OSS 20B`;
  if (raw === "openai/gpt-oss-120b") return `${activeProvider.name} • GPT-OSS 120B`;
  if (raw === "qwen/qwen3.8-27b") return `${activeProvider.name} • Qwen 3.8 27B`;
  if (raw.includes("codestral-22b")) return `${activeProvider.name} • Codestral 22B`;
  if (raw.includes("nemotron-70b")) return `${activeProvider.name} • Nemotron 70B`;
  if (raw.includes("deepseek-coder")) return `${activeProvider.name} • DeepSeek Coder`;
  if (raw.includes("deepseek-v4")) return `${activeProvider.name} • DeepSeek V4.1`;
  if (raw.includes("codellama-70b")) return `${activeProvider.name} • CodeLlama 70B`;
  if (raw.includes("codegemma")) return `${activeProvider.name} • CodeGemma 7B`;
  if (raw.includes("gemini-3.8-flash")) return `${activeProvider.name} • 3.8 Flash`;
  if (raw.includes("gemini-3.7-flash")) return `${activeProvider.name} • 3.7 Flash`;
  if (raw.includes("gemini-3.1-pro")) return `${activeProvider.name} • 3.1 Pro`;
  if (raw.includes("gemini-3.1-flash-lite")) return `${activeProvider.name} • 3.1 Flash-Lite`;
  if (raw.includes("gemini-3.5-flash")) return `${activeProvider.name} • 3.5 Flash`;
  if (raw === "gemini-2.5-flash") return `${activeProvider.name} • 2.5 Flash`;
  if (raw === "gemini-2.0-flash") return `${activeProvider.name} • 2.0 Flash`;
  if (raw === "gemini-2.5-pro") return `${activeProvider.name} • 2.5 Pro`;
  if (raw === "o3-mini") return `${activeProvider.name} • o3-mini`;
  if (raw === "gpt-4o-mini") return `${activeProvider.name} • 4o-Mini`;
  if (raw === "gpt-4o") return `${activeProvider.name} • GPT-4o`;
  if (raw.includes("claude-sonnet-4")) return `${activeProvider.name} • Claude Sonnet 4`;
  if (raw.includes("claude-3-7-sonnet") || raw.includes("claude-3.7-sonnet"))
    return `${activeProvider.name} • Claude 3.7 Sonnet`;
  if (raw.includes("claude-3-5-sonnet") || raw.includes("claude-3.5-sonnet"))
    return `${activeProvider.name} • Claude 3.5 Sonnet`;
  if (raw.includes("claude-3-5-haiku") || raw.includes("claude-3.5-haiku"))
    return `${activeProvider.name} • Claude 3.5 Haiku`;
  if (raw.includes("deepseek-chat-v3")) return `${activeProvider.name} • DeepSeek V3`;
  if (raw.includes("deepseek-r1")) return `${activeProvider.name} • DeepSeek R1`;
  const shortName = raw.split("/").pop() || raw;
  return `${activeProvider.name} • ${shortName}`;
}
