import { Component, Show, createMemo } from "solid-js";
import { ModalShell } from "../ui/ModalShell";
import {
  X,
  Sparkles,
  Download,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Radio,
  ArrowRight,
  Loader2,
  ExternalLink,
} from "lucide-solid";
import {
  updateState,
  checkForUpdates,
  downloadAndStageUpdate,
  checkHardwareSafety,
  openReleasesPage,
} from "../../services/update/core";
import {
  applyUpdateAndRelaunch,
  requestApplyOnExit,
} from "../../services/update/lifecycle";

interface UpdateModalProps {
  isOpen: boolean;
  onClose: () => void;
  isCompiling: boolean;
  isUploading: boolean;
}

export const UpdateModal: Component<UpdateModalProps> = (props) => {
  const state = () => updateState();

  const safety = createMemo(() => {
    return checkHardwareSafety(props.isCompiling, props.isUploading);
  });

  const formatBytes = (bytes: number) => {
    if (bytes <= 0) return "0 MB";
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }
    const mb = bytes / (1024 * 1024);
    return `${mb.toFixed(1)} MB`;
  };

  return (
    <ModalShell
      isOpen={props.isOpen}
      onClose={props.onClose}
      titleId="update-modal-title"
      size="md"
    >
      <div class="flex flex-col overflow-hidden text-text-primary font-sans">
          
          {/* Header */}
          <div class="flex items-center justify-between px-5 py-3.5 border-b border-border-subtle bg-bg-surface">
            <div class="flex items-center gap-2.5">
              <div class="text-accent-text">
                <Sparkles size={16} aria-hidden="true" />
              </div>
              <div>
                <h3 id="update-modal-title" class="text-sm font-semibold tracking-wide text-text-primary">
                  FlashCode Software Updates
                </h3>
                <p class="text-[11px] text-text-muted font-mono">
                  Signed software updates
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={props.onClose}
              aria-label="Close software updates"
              class="p-1 text-text-muted hover:text-text-primary hover:bg-bg-hover rounded-md transition-colors focus-visible:outline-none"
              title="Close"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          {/* Body Content */}
          <div class="p-5 flex flex-col gap-4 text-xs">
            
            {/* Checking State */}
            <Show when={state().phase === "checking"}>
              <div class="flex flex-col items-center justify-center py-8 gap-3 text-text-muted">
                <Loader2 size={28} class="animate-spin text-accent-text" />
                <p class="text-xs">Checking for updates…</p>
              </div>
            </Show>

            {/* Up To Date State */}
            <Show when={state().phase === "uptodate"}>
              <div class="flex flex-col items-center text-center py-6 gap-3">
                <div class="text-success-text">
                  <CheckCircle2 size={24} />
                </div>
                <div>
                  <h4 class="text-sm font-medium text-text-primary">FlashCode is Up to Date</h4>
                  <p class="text-text-muted mt-1">
                    You are running the latest version for the{" "}
                    <span class="text-accent-text uppercase font-mono">{state().channel}</span> channel.
                  </p>
                </div>
                <div class="flex items-center gap-1.5 text-[11px] text-text-muted font-mono">
                  <ShieldCheck size={14} class="text-success-text" />
                  <span>No newer signed release available</span>
                </div>
              </div>
            </Show>

            {/* Update Available State */}
            <Show when={state().phase === "available" && state().info}>
              <div class="flex flex-col gap-3">
                {/* Version Transition Banner */}
                <div class="flex items-center justify-between p-3 rounded-lg bg-bg-elevated border border-border-subtle">
                  <div class="flex items-center gap-3">
                    <span class="text-[11px] font-mono text-text-muted">
                      v{state().info?.currentVersion || "0.1.0"}
                    </span>
                    <ArrowRight size={14} class="text-text-muted" />
                    <span class="text-[11px] font-mono text-text-primary font-semibold">
                      v{state().info?.version}
                    </span>
                  </div>
                  <span class="text-[11px] text-text-muted font-medium">New Release Available</span>
                </div>

                {/* Release Notes */}
                <div class="flex flex-col gap-1.5">
                  <span class="text-[11px] font-medium text-text-muted">
                    Release Notes & Improvements
                  </span>
                  <div class="h-32 overflow-y-auto overscroll-contain p-3 rounded-lg bg-bg-canvas border border-border-subtle font-mono text-[11px] text-text-secondary leading-relaxed whitespace-pre-wrap select-text">
                    {state().info?.notes}
                  </div>
                </div>

                {/* Runtime Stream Metadata */}
                <div class="flex items-center justify-between pt-1 text-[11px] text-text-muted">
                  <span>Distribution Stream</span>
                  <span class="font-mono text-[10px] text-text-muted">
                    Stable · Ed25519 Verified
                  </span>
                </div>
              </div>
            </Show>

            {/* Downloading State */}
            <Show when={state().phase === "downloading"}>
              <div class="flex flex-col gap-3 py-4">
                <div class="flex items-center justify-between text-xs">
                  <span class="text-text-secondary flex items-center gap-1.5">
                    <Loader2 size={13} class="animate-spin text-accent-text" />
                    Downloading verified update package...
                  </span>
                  <span class="font-mono text-accent-text font-medium">{state().progress}%</span>
                </div>

                {/* Progress Bar */}
                <div class="w-full h-2 bg-bg-hover rounded-full overflow-hidden">
                  <div
                    class="h-full bg-accent transition-[width] duration-300 ease-out"
                    style={{ width: `${state().progress}%` }}
                  />
                </div>

                <div class="flex items-center justify-between text-[11px] text-text-muted font-mono">
                  <span>{formatBytes(state().downloadedBytes)} / {formatBytes(state().totalBytes)}</span>
                  <span>
                    {state().statusDetail ||
                      (state().downloadAttempt > 1
                        ? `Attempt ${state().downloadAttempt}/${state().downloadMaxAttempts}`
                        : "Resumable download")}
                  </span>
                </div>
              </div>
            </Show>

            {/* Verifying State */}
            <Show when={state().phase === "verifying"}>
              <div class="flex flex-col items-center justify-center py-8 gap-3 text-text-secondary">
                <Loader2 size={28} class="animate-spin text-accent-text" />
                <div class="text-center">
                  <p class="text-xs font-medium">
                    Verifying FlashCode v{state().info?.version || ""}...
                  </p>
                  <p class="text-[11px] text-text-muted mt-1">
                    {state().statusDetail || "Checking Ed25519 signature and release version."}
                  </p>
                </div>
              </div>
            </Show>

            {/* Installing State */}
            <Show when={state().phase === "installing"}>
              <div class="flex flex-col items-center justify-center py-8 gap-3 text-text-secondary">
                <Loader2 size={28} class="animate-spin text-emerald-400" />
                <div class="text-center">
                  <p class="text-xs font-medium">
                    Installing FlashCode v{state().info?.version || ""}...
                  </p>
                  <p class="text-[11px] text-text-muted mt-1">
                    {state().capabilities?.requiresElevation
                      ? "Complete the system administrator prompt if requested."
                      : "Finalizing package swap and restarting automatically."}
                  </p>
                </div>
              </div>
            </Show>

            {/* Update Ready (Downloaded & Staged) */}
            <Show when={state().phase === "ready"}>
              <div class="flex flex-col gap-3">
                <div class="flex items-start gap-2.5">
                  <CheckCircle2 size={18} class="text-success-text shrink-0 mt-0.5" />
                  <div>
                    <h5 class="font-medium text-text-primary">Update Downloaded & Verified</h5>
                    <p class="text-[11px] text-text-muted mt-0.5">
                      Version {state().info?.version} is staged and ready to be applied.
                    </p>
                  </div>
                </div>

                {/* Recoverable install error notice (e.g. canceled elevation prompt) */}
                <Show when={state().errorMessage}>
                  <div class="border-l-2 border-warning/60 pl-3 flex items-start gap-2.5 text-warning-text">
                    <AlertTriangle size={16} class="shrink-0 mt-0.5" />
                    <p class="text-[11px] leading-relaxed">{state().errorMessage}</p>
                  </div>
                </Show>

                {/* Hardware Safety Blocker */}
                <Show when={!safety().safe}>
                  <div class="border-l-2 border-warning/60 pl-3 flex items-start gap-2.5 text-warning-text">
                    <AlertTriangle size={18} class="shrink-0 mt-0.5" />
                    <div>
                      <h5 class="font-medium">Hardware Safety Interlock Active</h5>
                      <p class="text-[11px] text-text-muted mt-0.5">
                        {safety().reason} Restarting is locked until this operation finishes to protect the target device.
                      </p>
                    </div>
                  </div>
                </Show>

                <p class="text-[11px] text-text-muted leading-relaxed">
                  {state().capabilities?.requiresElevation
                    ? "Restart & Update will request system administrator permission to upgrade the installed .deb package, or arm Install on Exit."
                    : "Click Restart & Update to relaunch immediately, or leave it staged to install seamlessly when you close FlashCode."}
                </p>
              </div>
            </Show>

            {/* Error State */}
            <Show when={state().phase === "error"}>
              <div class="border-l-2 border-danger/60 pl-3 flex flex-col gap-2">
                <div class="flex items-start gap-2.5">
                  <AlertTriangle size={18} class="shrink-0 mt-0.5 text-danger-text" />
                  <div class="flex-1">
                    <h5 class="font-medium text-text-primary">Update Process Encountered an Issue</h5>
                    <p class="text-[11px] text-danger-text mt-1 font-mono break-words">
                      {state().errorMessage}
                    </p>
                    <Show when={state().canRetryDownload && state().downloadedBytes > 0}>
                      <p class="text-[11px] text-text-muted mt-1 font-mono">
                        Saved {formatBytes(state().downloadedBytes)}
                        {state().totalBytes > 0 ? ` / ${formatBytes(state().totalBytes)}` : ""} — retry resumes from where it stopped.
                      </p>
                    </Show>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openReleasesPage()}
                  class="self-start flex items-center gap-1.5 text-[11px] text-accent-text hover:underline cursor-pointer ml-6"
                >
                  <ExternalLink size={12} />
                  <span>Download Manually from GitHub Releases</span>
                </button>
              </div>
            </Show>

          </div>

          {/* Footer Actions */}
          <div class="px-5 py-3.5 border-t border-border-subtle bg-bg-surface flex items-center justify-between">
            <div class="flex items-center gap-1.5 text-[10px] text-text-muted font-mono">
              <Radio size={12} class="text-accent-text" />
              <span>Channel: {state().channel.toUpperCase()}</span>
            </div>

            <div class="flex items-center gap-2">
              {/* Available State Buttons */}
              <Show when={state().phase === "available"}>
                <button
                  onClick={props.onClose}
                  class="px-3 py-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors text-xs"
                >
                  Remind Later
                </button>
                <button
                  onClick={downloadAndStageUpdate}
                  class="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg font-semibold transition-colors text-xs"
                >
                  <Download size={13} />
                  <span>Download & Install</span>
                </button>
              </Show>

              {/* Ready State Buttons */}
              <Show when={state().phase === "ready"}>
                <button
                  onClick={() => {
                    requestApplyOnExit();
                    props.onClose();
                  }}
                  class="px-3 py-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors text-xs cursor-pointer"
                >
                  {state().applyOnExitRequested ? "Exit Install Armed" : "Install on Exit"}
                </button>
                <button
                  onClick={() =>
                    applyUpdateAndRelaunch({
                      isCompiling: props.isCompiling,
                      isUploading: props.isUploading,
                    })
                  }
                  disabled={!safety().safe}
                  class={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-md font-semibold transition-colors text-xs shadow-sm ${
                    safety().safe
                      ? "bg-emerald-500 hover:bg-emerald-400 text-black cursor-pointer"
                      : "bg-bg-hover text-text-muted cursor-not-allowed opacity-60"
                  }`}
                >
                  <RefreshCw size={13} />
                  <span class="ui-trim">Restart & Update</span>
                </button>
              </Show>

              {/* Up to Date / Error / Idle State Buttons */}
              <Show when={state().phase === "uptodate" || state().phase === "error" || state().phase === "idle"}>
                <Show when={state().phase === "error" && state().canRetryDownload && state().info}>
                  <button
                    onClick={downloadAndStageUpdate}
                    class="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg font-semibold transition-colors text-xs cursor-pointer"
                  >
                    <Download size={12} />
                    <span>{state().downloadedBytes > 0 ? "Resume Download" : "Retry Download"}</span>
                  </button>
                </Show>
                <button
                  onClick={() => checkForUpdates(true)}
                  class="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-bg-hover hover:bg-border-strong text-text-primary transition-colors text-xs cursor-pointer"
                >
                  <RefreshCw size={12} />
                  <span>Check Again</span>
                </button>
                <button
                  onClick={props.onClose}
                  class="px-3.5 py-1.5 rounded-md bg-bg-hover hover:bg-border-strong text-text-primary transition-colors text-xs cursor-pointer"
                >
                  Close
                </button>
              </Show>
            </div>
          </div>

        </div>
    </ModalShell>
  );
};
