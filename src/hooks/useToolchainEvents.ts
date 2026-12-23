import { createSignal, onMount, onCleanup } from "solid-js";
import type { MemoryReport } from "../services/memoryAnalyzer";
import { isTauri } from "../services/utils";
import { logger } from "../services/logger.ts";
import { listenEvent } from "../services/ipc.ts";
import { recordIpcEvent } from "../services/perfTrace.ts";

export interface UseToolchainEventsOptions {
  isCompiling: () => boolean;
  addLog: (msg: string) => void;
  enqueueLogs?: (msgs: readonly string[]) => void;
  onUploadStreamLog?: () => void;
}

export function useToolchainEvents(options: UseToolchainEventsOptions) {
  const [memoryReport, setMemoryReport] = createSignal<MemoryReport | null>(null);
  const [compileStatusText, setCompileStatusText] = createSignal<string | null>(null);
  const [backgroundStatusText, setBackgroundStatusText] = createSignal<string | null>(null);

  let isDisposed = false;
  const unlisteners: Array<() => void> = [];

  onMount(() => {
    const registerListener = <T,>(eventName: string, handler: (payload: T) => void) => {
      listenEvent<T>(eventName, handler)
        .then((unlisten) => {
          if (isDisposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch((err: unknown) => {
          logger.warn("toolchain", `Failed to register ${eventName} listener`, err);
        });
    };

    if (isTauri()) {
      registerListener<MemoryReport>("compile-memory-report", (payload) => {
        recordIpcEvent();
        if (payload) setMemoryReport(payload);
      });

      registerListener<{ stage?: string; type?: string; message?: string }>(
        "upload-progress",
        (payload) => {
          recordIpcEvent();
          if (payload?.message) {
            options.onUploadStreamLog?.();
            if (
              options.enqueueLogs &&
              (payload.type === "stdout" || payload.type === "stderr")
            ) {
              options.enqueueLogs([payload.message]);
            } else {
              options.addLog(payload.message);
            }
          }
        }
      );

      registerListener<{
        stage?: string;
        entries?: Array<{ type?: string; message?: string }>;
      }>("upload-progress-batch", (payload) => {
        recordIpcEvent();
        const entries = payload?.entries;
        if (!Array.isArray(entries) || entries.length === 0) return;
        const msgs: string[] = [];
        for (let i = 0; i < entries.length; i++) {
          const msg = entries[i]?.message;
          if (msg) msgs.push(msg);
        }
        if (msgs.length === 0) return;
        options.onUploadStreamLog?.();
        if (options.enqueueLogs) {
          options.enqueueLogs(msgs);
        } else {
          for (let i = 0; i < msgs.length; i++) {
            const msg = msgs[i];
            if (msg !== undefined) options.addLog(msg);
          }
        }
      });

      let lastCompilerLog = "";
      registerListener<string>("compiler-log", (payload) => {
        recordIpcEvent();
        const msg = typeof payload === "string" ? payload.trim() : "";
        if (!msg || msg === lastCompilerLog) return;
        lastCompilerLog = msg;
        options.addLog(msg);
        if (options.isCompiling() && msg.startsWith("[Compiler] Compiling")) {
          setCompileStatusText(msg.replace("[Compiler] ", ""));
        }
      });

      let lastCoreLog = "";
      let lastCoreBucket = -1;
      let lastCoreStage = "";
      let lastCorePkg = "";
      registerListener<{
        platformId?: string;
        stage?: string;
        message?: string;
        progressPct?: number;
      }>("core-install-progress", (payload) => {
        recordIpcEvent();
        const msg = payload?.message?.trim();
        const pid = payload?.platformId?.trim() || "core";
        const stage = payload?.stage || "";
        const pct = typeof payload?.progressPct === "number" ? payload.progressPct : 0;
        if (!msg) return;

        if (stage === "done" || stage === "error" || stage === "paused") {
          if (options.isCompiling()) setCompileStatusText(null);
          setBackgroundStatusText(null);
          lastCoreBucket = -1;
          lastCoreStage = "";
          lastCorePkg = "";
        } else {
          const pctTag = pct > 0 && pct < 100 && !msg.includes("%") ? ` (${pct}%)` : "";
          const label = `${pid}: ${msg}${pctTag}`;
          if (options.isCompiling()) setCompileStatusText(label);
          else setBackgroundStatusText(label);
        }

        if (stage === "stderr") return;
        const isMilestoneStage =
          stage === "info" ||
          stage === "queued" ||
          stage === "index" ||
          stage === "warning" ||
          stage === "paused" ||
          stage === "error" ||
          stage === "done";
        const isInstallMilestone = stage === "install" && !msg.includes("%");
        if (stage === "install" && msg.includes("%")) {
          const pkg = msg.split(/\s+/)[0] || "";
          if (pkg && pkg !== lastCorePkg) {
            lastCorePkg = pkg;
            lastCoreBucket = -1;
          }
        }
        const bucket = Math.floor(pct / 25);
        if (
          isMilestoneStage ||
          isInstallMilestone ||
          stage !== lastCoreStage ||
          bucket > lastCoreBucket
        ) {
          lastCoreStage = stage;
          lastCoreBucket = bucket;
          if (msg !== lastCoreLog) {
            lastCoreLog = msg;
            options.addLog(`[Board Setup] ${msg}`);
          }
        }
      });

      let lastBootstrapLog = "";
      registerListener<{ stage?: string; coreId?: string | null; message?: string }>(
        "toolchain-bootstrap-progress",
        (payload) => {
          recordIpcEvent();
          const stage = payload?.stage || "";
          const msg = payload?.message?.trim() || "";
          if (stage === "installing-core" && msg) {
            setBackgroundStatusText(msg);
            if (msg !== lastBootstrapLog) {
              lastBootstrapLog = msg;
              options.addLog(`[Setup] ${msg}`);
            }
          } else if (stage === "ready") {
            setBackgroundStatusText(null);
            if (msg && msg !== lastBootstrapLog) {
              lastBootstrapLog = msg;
              options.addLog(`[Setup] ${msg}`);
            }
          } else if (stage === "error") {
            setBackgroundStatusText(null);
            if (msg && msg !== lastBootstrapLog) {
              lastBootstrapLog = msg;
              options.addLog(`[Setup Warning] ${msg}`);
            }
          }
        }
      );
    }
  });

  onCleanup(() => {
    isDisposed = true;
    while (unlisteners.length > 0) {
      unlisteners.pop()?.();
    }
  });

  return {
    memoryReport,
    compileStatusText,
    setCompileStatusText,
    backgroundStatusText,
  };
}
