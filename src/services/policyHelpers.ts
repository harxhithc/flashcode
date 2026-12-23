export interface GovernancePolicy {
  airGappedMode: boolean;
  disableAutoUpdate: boolean;
  lockedByAdmin: boolean;
  allowedAiBaseUrls: string[];
  policySource: "system" | "user" | "default" | string;
}

export const DEFAULT_GOVERNANCE_POLICY: GovernancePolicy = {
  airGappedMode: false,
  disableAutoUpdate: false,
  lockedByAdmin: false,
  allowedAiBaseUrls: [],
  policySource: "default",
};

export function extractPolicyHost(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  const afterScheme = (trimmed.includes("://") ? trimmed.split("://")[1] : trimmed) ?? "";
  const authority = afterScheme.split("/")[0]?.split("?")[0] || "";
  const hostPort = authority.includes("@") ? authority.split("@").pop() || "" : authority;

  if (hostPort.startsWith("[")) {
    const end = hostPort.indexOf("]");
    return end > 0 ? hostPort.slice(1, end).toLowerCase() : null;
  }

  const host = hostPort.split(":")[0]?.trim().toLowerCase();
  return host || null;
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h === "::1" || h === "127.0.0.1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

export function isEndpointAllowedByPolicy(
  endpointUrl: string,
  policy: GovernancePolicy
): boolean {
  if (!policy.airGappedMode) return true;
  const host = extractPolicyHost(endpointUrl);
  if (!host) return false;
  if (isLoopbackHost(host)) return true;

  const norm = endpointUrl.trim().replace(/\/+$/, "").toLowerCase();
  return policy.allowedAiBaseUrls.some((allowed) => {
    const clean = allowed.trim().replace(/\/+$/, "").toLowerCase();
    return clean.length > 0 && (norm === clean || norm.startsWith(`${clean}/`));
  });
}
