export interface UpdateWarningVisibilityInput {
  isOpen: boolean;
  phase: string;
  autoUpdateEnabled: boolean;
  lastCheckStatus: string | null | undefined;
  lastCheckError: string | null | undefined;
}

export function normalizeNumericSetting(
  rawValue: string | number,
  fallback: number,
  min: number,
  max: number
): number {
  const str = typeof rawValue === "number" ? String(rawValue) : rawValue.trim();
  if (!str) return fallback;
  const parsed = Number(str);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

export function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function formatLastCheckedLabel(
  timestamp: number | null,
  now = Date.now()
): string {
  if (!timestamp) return "Never";
  const diffMs = Math.max(0, now - timestamp);
  if (diffMs < 60_000) return "Just now";
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  const date = new Date(timestamp);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function formatBackendPlatformLabel(os: string, arch: string): string {
  const osNorm = os.trim().toLowerCase();
  const osLabel =
    osNorm === "windows" ? "Windows" : osNorm === "macos" ? "macOS" : osNorm === "linux" ? "Linux" : os;
  const archLabel = arch.trim() || "unknown";
  return `${osLabel} (${archLabel})`;
}

export function getPlatformDisplayLabel(
  userAgent?: string,
  capabilities?: { os: string; arch: string } | null
): string {
  if (capabilities?.os && capabilities?.arch) {
    return formatBackendPlatformLabel(capabilities.os, capabilities.arch);
  }
  if (!userAgent) return "Desktop";
  const ua = userAgent.toLowerCase();
  if (ua.includes("win")) return "Windows";
  if (ua.includes("mac")) return "macOS";
  if (ua.includes("linux")) return "Linux";
  return "Desktop";
}

export function shouldShowUpdateErrorBanner(input: UpdateWarningVisibilityInput): boolean {
  if (!input.isOpen) return false;
  if (input.phase === "error") return true;
  return (
    input.autoUpdateEnabled &&
    input.phase === "idle" &&
    input.lastCheckStatus === "error" &&
    Boolean(input.lastCheckError)
  );
}
