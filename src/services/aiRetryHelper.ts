import { extractPolicyHost, isLoopbackHost } from "./policyHelpers.ts";

export const RETRY_BACKOFF_MS = [1500, 3500, 7000] as const;

export type ProviderLocality = "cloud" | "local";

const LOCAL_PROVIDER_IDS = new Set([
  "lmstudio",
  "ollama",
  "vllm",
  "local",
  "llamacpp",
  "llama.cpp",
  "koboldcpp",
  "jan",
  "gpt4all",
]);

export interface FailoverProviderCandidate {
  id: string;
  name: string;
  baseUrl?: string | undefined;
  selectedModel?: string | undefined;
  enabled: boolean;
  requiresKey: boolean;
}

function isPrivateOrLocalHostname(host: string): boolean {
  if (isLoopbackHost(host) || host === "0.0.0.0") return true;
  if (host.endsWith(".local")) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (host.startsWith("fc00:") || host.startsWith("fd") || host.startsWith("fe80:")) {
    return true;
  }
  return false;
}

/**
 * Returns true when a provider ID or endpoint URL targets a local runtime
 * (Ollama, LM Studio, vLLM, loopback, or private LAN host) rather than a cloud API.
 */
export function isLocalAiEndpoint(providerId: string, baseUrl = ""): boolean {
  const p = (providerId || "").trim().toLowerCase();
  const u = (baseUrl || "").trim().toLowerCase();
  if (
    LOCAL_PROVIDER_IDS.has(p) ||
    u.includes(":1234") ||
    u.includes(":11434") ||
    u.includes(":8000") ||
    u.includes(":8001")
  ) {
    return true;
  }
  const host = extractPolicyHost(u);
  return host ? isPrivateOrLocalHostname(host) : false;
}

/** Classifies a provider endpoint into its failover locality tier ("cloud" vs "local"). */
export function getProviderLocality(providerId: string, baseUrl = ""): ProviderLocality {
  return isLocalAiEndpoint(providerId, baseUrl) ? "local" : "cloud";
}

/**
 * Enforces strict locality separation: cloud providers only fail over to cloud
 * backups (never local runtimes like Ollama or LM Studio), and local providers
 * never fail over to cloud APIs.
 */
export function canFailoverBetween(
  primary: Pick<FailoverProviderCandidate, "id" | "baseUrl">,
  candidate: Pick<FailoverProviderCandidate, "id" | "baseUrl">
): boolean {
  return (
    getProviderLocality(primary.id, primary.baseUrl || "") ===
    getProviderLocality(candidate.id, candidate.baseUrl || "")
  );
}

export function isRequestTooLargeError(errMsg: string, statusCode?: number): boolean {
  if (statusCode === 413) return true;
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("http 413") ||
    lower.includes("request too large") ||
    lower.includes("request exceeds") ||
    lower.includes("tokens per minute") ||
    /\btpm\b/i.test(errMsg) ||
    lower.includes("context_length_exceeded") ||
    lower.includes("maximum context length")
  );
}

export function isQuotaExhaustedError(errMsg: string): boolean {
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("http 429") ||
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("resource_exhausted") ||
    lower.includes("too many requests") ||
    isRequestTooLargeError(errMsg)
  );
}

export function isRetryableAiError(errMsg: string, statusCode?: number): boolean {
  if (
    statusCode !== undefined &&
    (statusCode === 408 ||
      statusCode === 413 ||
      statusCode === 429 ||
      (statusCode >= 500 && statusCode <= 504))
  ) {
    return true;
  }
  if (isQuotaExhaustedError(errMsg)) return true;
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("failed reading ai stream") ||
    lower.includes("failed reading ollama stream") ||
    lower.includes("stream interrupted") ||
    lower.includes("http 500") ||
    lower.includes("http 502") ||
    lower.includes("http 503") ||
    lower.includes("http 504") ||
    lower.includes("http 529") ||
    lower.includes("http 408") ||
    lower.includes("overloaded") ||
    lower.includes("service unavailable") ||
    lower.includes("bad gateway") ||
    lower.includes("gateway timeout") ||
    lower.includes("connection reset") ||
    lower.includes("econnreset") ||
    lower.includes("ai request failed:")
  );
}

export function parseRetryAfterHeaderMs(rawHeader: string | null): number | null {
  if (!rawHeader) return null;
  const secs = Number.parseFloat(rawHeader.trim());
  if (!Number.isFinite(secs) || secs <= 0) return null;
  return Math.min(12_000, Math.max(500, Math.round(secs * 1000)));
}

export interface PickFailoverOptions {
  /** Optional explicit base URL for the failed primary provider. */
  primaryBaseUrl?: string | undefined;
  /** Keep cloud and local providers in strictly separate failover pools (default: true). */
  enforceLocalityIsolation?: boolean | undefined;
}

export function pickFailoverCandidates<T extends FailoverProviderCandidate>(
  providers: Record<string, T>,
  failedProviderId: string,
  hasKeyMap: Record<string, boolean>,
  options?: PickFailoverOptions
): T[] {
  const enforceLocality = options?.enforceLocalityIsolation !== false;
  const failedProvider = providers[failedProviderId];
  const resolvedPrimaryBaseUrl = options?.primaryBaseUrl ?? failedProvider?.baseUrl;
  const primaryRef: Pick<FailoverProviderCandidate, "id" | "baseUrl"> = {
    id: failedProviderId,
    ...(resolvedPrimaryBaseUrl !== undefined ? { baseUrl: resolvedPrimaryBaseUrl } : {}),
  };

  return Object.values(providers).filter((p) => {
    if (p.id === failedProviderId || !p.enabled) return false;
    if (p.requiresKey && !hasKeyMap[p.id]) return false;
    if (enforceLocality && !canFailoverBetween(primaryRef, p)) return false;
    return true;
  });
}
