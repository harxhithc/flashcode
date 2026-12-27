import { invokeCommand } from "./ipc.ts";
import { isTauri } from "./utils.ts";
import { getCurrentWindowLabel } from "./ipc.ts";
import { logger } from "./logger.ts";
import type { BuildResult } from "../types/api.ts";

export async function generateCompileCommands(
  sketchDir: string,
  fqbn: string
): Promise<string | null> {
  if (!isTauri() || !sketchDir || !fqbn) return null;
  try {
    return await invokeCommand<string>("generate_compile_commands", { sketchDir, fqbn });
  } catch (e) {
    logger.warn("compiler", "compile_commands.json generation skipped", e);
    return null;
  }
}

export async function compileSketch(
  code: string,
  fqbn: string,
  _mode: "verify" | "full" = "verify",
  files?: { name: string; content: string }[],
  signal?: AbortSignal,
  sketchPath?: string
): Promise<BuildResult> {
  if (isTauri()) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const windowLabel = getCurrentWindowLabel();
    const onAbort = () => {
      void invokeCommand<boolean>("cancel_compile", { windowLabel }).catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await invokeCommand<BuildResult>("compile_sketch", {
        code,
        sketchPath: sketchPath || null,
        fqbn,
        files: files || null,
        windowLabel,
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  throw new Error("Compilation requires the FlashCode Desktop (Tauri) runtime.");
}

export const UPLOAD_STOPPED_PREFIX = "[Upload Stopped]";

let nextUploadSeq = 0;

export function isUploadStoppedMessage(stderr: string): boolean {
  return stderr.trimStart().startsWith(UPLOAD_STOPPED_PREFIX);
}

export function isCancellationMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("aborted") || lower.includes("cancelled");
}

export function getActiveLibraryDownloadBlocker(
  autoInstallingLib: string | null,
  isInstallingLib: boolean,
  missingLibs: readonly { suggested_library: string }[]
): string | null {
  const autoLib = autoInstallingLib?.trim();
  if (autoLib) return autoLib;
  if (isInstallingLib) {
    const manualLib = missingLibs[0]?.suggested_library?.trim();
    if (manualLib) return manualLib;
  }
  return null;
}

export async function uploadSketch(
  code: string,
  fqbn: string,
  port: string,
  files?: { name: string; content: string }[],
  _onProgress?: (line: string, type: string) => void,
  uploadSpeed?: number | string,
  signal?: AbortSignal,
  sketchPath?: string,
  otaPassword?: string,
  runId?: string
): Promise<BuildResult> {
  if (isTauri()) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const windowLabel = getCurrentWindowLabel();
    const effectiveRunId = runId?.trim() || `upload-${Date.now()}-${++nextUploadSeq}`;
    const onAbort = () => {
      void invokeCommand<boolean>("cancel_compile", {
        windowLabel,
        runId: effectiveRunId,
      }).catch((err: unknown) => {
        logger.warn("compiler", "cancel_compile IPC failed", err);
      });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await invokeCommand<BuildResult>("upload_sketch", {
        request: {
          code,
          sketchPath: sketchPath || null,
          fqbn,
          port,
          files: files || null,
          uploadSpeed: uploadSpeed !== undefined && uploadSpeed !== "auto" ? String(uploadSpeed) : null,
          otaPassword: otaPassword || null,
          windowLabel,
          runId: effectiveRunId,
        },
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  return {
    success: false,
    elapsed_ms: 0,
    stdout: "",
    stderr: "Uploading firmware requires the FlashCode Desktop (Tauri) runtime.",
    ccache_used: false,
    cached_build: false,
  };
}
