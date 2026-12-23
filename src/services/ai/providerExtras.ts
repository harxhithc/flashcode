import type { AIProviderOptions } from "../aiConfigStore.ts";
import { isOpenRouterEndpoint } from "../providerAdapters/detection.ts";

const DEFAULT_OPENROUTER_SITE_URL = "https://flashcodeide.com";
const DEFAULT_OPENROUTER_APP_NAME = "FlashCode IDE";

export interface OpenRouterRequestExtras {
  fallbackModels?: string[];
  openrouterProvider?: {
    sort?: string;
    allowFallbacks?: boolean;
    dataCollection?: string;
    zdr?: boolean;
    order?: string[];
    ignore?: string[];
  };
  providerHeaders?: {
    httpReferer?: string;
    xTitle?: string;
  };
}

export function buildProviderRequestExtras(
  providerId: string,
  baseUrl: string,
  options?: AIProviderOptions
): OpenRouterRequestExtras {
  if (!isOpenRouterEndpoint(providerId, baseUrl)) {
    return {};
  }
  const providerHeaders = {
    httpReferer: options?.siteUrl?.trim() || DEFAULT_OPENROUTER_SITE_URL,
    xTitle: options?.appName?.trim() || DEFAULT_OPENROUTER_APP_NAME,
  };
  const openrouterProvider: NonNullable<OpenRouterRequestExtras["openrouterProvider"]> = {};
  if (options?.providerSort && options.providerSort !== "default") {
    openrouterProvider.sort = options.providerSort;
  }
  if (options?.allowFallbacks === false) {
    openrouterProvider.allowFallbacks = false;
  }
  if (options?.dataCollection && options.dataCollection !== "default") {
    openrouterProvider.dataCollection = options.dataCollection;
  }
  if (options?.zdr) {
    openrouterProvider.zdr = true;
  }
  if (options?.providerOrder?.length) {
    openrouterProvider.order = options.providerOrder;
  }
  if (options?.providerIgnore?.length) {
    openrouterProvider.ignore = options.providerIgnore;
  }
  return {
    providerHeaders,
    ...(options?.fallbackModels?.length ? { fallbackModels: options.fallbackModels } : {}),
    ...(Object.keys(openrouterProvider).length > 0 ? { openrouterProvider } : {}),
  };
}

export function resolveProviderTemperature(
  defaultTemp: number,
  options?: AIProviderOptions
): number {
  return typeof options?.temperature === "number" && Number.isFinite(options.temperature)
    ? options.temperature
    : defaultTemp;
}
