import { invokeCommand } from "../ipc.ts";
import { isLocalAiEndpoint } from "../aiRetryHelper.ts";
import { getErrorMessage, isTauri } from "../utils.ts";
import { raceWithAbortSignal, withTimeout } from "./providerChat/retry.ts";
import { testAIProvider } from "./providerConfig.ts";
import type { TestProviderResult } from "./types.ts";

const BACKUP_HEALTH_TTL_MS = 30_000;
const BACKUP_HEALTH_TIMEOUT_MS = 3_000;

interface BackupHealthCacheEntry {
  healthy: boolean;
  reason?: string | undefined;
  checkedAt: number;
}

const backupHealthCache = new Map<string, BackupHealthCacheEntry>();

export function clearBackupHealthCacheForTests(): void {
  backupHealthCache.clear();
}

export async function checkBackupProviderHealth(
  providerId: string,
  baseUrl: string,
  signal?: AbortSignal
): Promise<{ healthy: boolean; reason?: string }> {
  const cacheKey = `${providerId.trim().toLowerCase()}|${baseUrl.trim().replace(/\/+$/, "").toLowerCase()}`;
  const cached = backupHealthCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < BACKUP_HEALTH_TTL_MS) {
    return cached.healthy
      ? { healthy: true }
      : { healthy: false, reason: cached.reason || "Health check failed" };
  }

  try {
    const checkPromise = isTauri()
      ? invokeCommand<TestProviderResult>("ai_test_connection", {
          req: { providerId, baseUrl, apiKey: null },
        })
      : testAIProvider({ providerId, baseUrl });

    const res = await raceWithAbortSignal(
      withTimeout(checkPromise, BACKUP_HEALTH_TIMEOUT_MS, () => ({
        success: false,
        error: "Backup health check timed out.",
      })),
      signal
    );
    if (res.success) {
      if (
        isLocalAiEndpoint(providerId, baseUrl) &&
        /\bno model loaded\b/i.test(res.message || "")
      ) {
        const reason = res.message || "Local AI server has no model loaded.";
        backupHealthCache.set(cacheKey, { healthy: false, reason, checkedAt: Date.now() });
        return { healthy: false, reason };
      }
      backupHealthCache.set(cacheKey, { healthy: true, checkedAt: Date.now() });
      return { healthy: true };
    }
    const reason = res.error || "Health check failed";
    backupHealthCache.set(cacheKey, { healthy: false, reason, checkedAt: Date.now() });
    return { healthy: false, reason };
  } catch (err: unknown) {
    const msg = getErrorMessage(err);
    backupHealthCache.set(cacheKey, {
      healthy: false,
      reason: msg,
      checkedAt: Date.now(),
    });
    return { healthy: false, reason: msg };
  }
}
