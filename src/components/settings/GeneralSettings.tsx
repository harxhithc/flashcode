import { Component, Show } from "solid-js";
import { AlertCircle, CheckCircle2, RefreshCw, Sparkles, X } from "lucide-solid";
import type { GovernancePolicy } from "../../services/policy";
import {
  checkForUpdates,
  downloadAndStageUpdate,
  openReleasesPage,
  type UpdateState,
} from "../../services/update/core";
import { formatLastCheckedLabel } from "../../services/ui/settingsForm.ts";

export interface GeneralSettingsProps {
  updateState: UpdateState;
  governancePolicy: GovernancePolicy;
  policyError: string | null;
  appVersion: string;
  updateErrorVisible: boolean;
  onDismissUpdateError: () => void;
  onToggleAutoUpdate: () => void;
  onToggleAirGapped: () => void;
  onOpenUpdateModal: () => void;
}

export const GeneralSettings: Component<GeneralSettingsProps> = (props) => {
  const autoUpdateLocked = () =>
    props.governancePolicy.lockedByAdmin || props.governancePolicy.disableAutoUpdate;

  return (
    <>
      <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex items-center justify-between">
        <div class="flex flex-col gap-0.5">
          <span class="font-medium text-text-primary">Automatic Updates</span>
          <span class="text-[11px] text-text-muted">Check for background updates</span>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={props.updateState.autoUpdateEnabled && !props.governancePolicy.disableAutoUpdate}
          disabled={autoUpdateLocked()}
          title={
            autoUpdateLocked()
              ? "Managed by Enterprise Governance Policy"
              : "Toggle automatic updates"
          }
          onClick={props.onToggleAutoUpdate}
          class={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-150 ease-in-out focus-visible:outline-none disabled:opacity-45 disabled:cursor-not-allowed ${
            autoUpdateLocked() ? "" : "cursor-pointer"
          } ${
            props.updateState.autoUpdateEnabled && !props.governancePolicy.disableAutoUpdate
              ? "bg-accent"
              : "bg-border-strong"
          }`}
        >
          <span
            class={`pointer-events-none inline-block h-4 w-4 transform rounded-full shadow-sm transition duration-150 ease-in-out ${
              props.updateState.autoUpdateEnabled && !props.governancePolicy.disableAutoUpdate
                ? "translate-x-4 bg-accent-fg"
                : "translate-x-0 bg-white"
            }`}
          />
        </button>
      </div>

      <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex flex-col gap-2">
        <div class="flex items-center justify-between gap-3">
          <div class="flex flex-col gap-0.5">
            <div class="flex items-center gap-1.5">
              <span class="font-medium text-text-primary">Air-Gapped Mode</span>
              <Show when={props.governancePolicy.lockedByAdmin}>
                <span class="text-[10px] text-warning-text font-mono">IT LOCKED</span>
              </Show>
            </div>
            <span class="text-[11px] text-text-muted">Allow only local loopback endpoints</span>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={props.governancePolicy.airGappedMode}
            disabled={props.governancePolicy.lockedByAdmin}
            title={
              props.governancePolicy.lockedByAdmin
                ? "Locked by administrator policy.json"
                : "Toggle Air-Gapped Local-Only Mode"
            }
            onClick={props.onToggleAirGapped}
            class={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-150 ease-in-out focus-visible:outline-none disabled:opacity-45 disabled:cursor-not-allowed ${
              props.governancePolicy.lockedByAdmin ? "" : "cursor-pointer"
            } ${props.governancePolicy.airGappedMode ? "bg-accent" : "bg-border-strong"}`}
          >
            <span
              class={`pointer-events-none inline-block h-4 w-4 transform rounded-full shadow-sm transition duration-150 ease-in-out ${
                props.governancePolicy.airGappedMode ? "translate-x-4 bg-accent-fg" : "translate-x-0 bg-white"
              }`}
            />
          </button>
        </div>
        <Show when={props.policyError}>
          <div class="text-[11px] text-red-400 font-mono">{props.policyError}</div>
        </Show>
      </div>

      <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <div>
            <div class="font-mono text-text-secondary text-xs">
              FlashCode <span class="text-text-muted font-normal">v{props.appVersion}</span>
            </div>
            <div class="text-[10px] text-text-muted font-mono mt-0.5">
              Last checked: {formatLastCheckedLabel(props.updateState.lastChecked)}
              <Show when={props.updateState.lastCheckStatus === "error" && props.updateState.phase !== "checking"}>
                <span class="text-amber-400/90"> · Check failed</span>
              </Show>
            </div>
          </div>

          <button
            onClick={() => {
              props.onDismissUpdateError();
              void checkForUpdates(true);
            }}
            disabled={
              props.updateState.phase === "checking" ||
              props.updateState.phase === "downloading" ||
              props.updateState.phase === "verifying"
            }
            class="px-3 py-1.5 rounded-md bg-bg-hover hover:bg-border-strong active:bg-bg-elevated text-text-primary border border-border-strong hover:border-border-control transition-colors text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {props.updateState.phase === "checking" ? "Checking..." : "Check Updates"}
          </button>
        </div>

        <Show when={props.updateState.phase === "uptodate"}>
          <div class="flex items-center gap-2 pt-1 text-emerald-400 text-[11px]">
            <CheckCircle2 size={13} class="shrink-0" />
            <span>FlashCode is up to date.</span>
          </div>
        </Show>

        <Show when={props.updateState.phase === "available"}>
          <div class="flex items-center justify-between pt-1 border-t border-border-subtle">
            <div class="flex items-center gap-1.5 text-accent-text text-[11px]">
              <Sparkles size={13} class="shrink-0 motion-safe:animate-pulse" />
              <span>Version {props.updateState.info?.version} is available!</span>
            </div>
            <button
              onClick={props.onOpenUpdateModal}
              class="px-2.5 py-1 rounded bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-[10px] transition-colors cursor-pointer"
            >
              View & Install
            </button>
          </div>
        </Show>

        <Show when={props.updateState.phase === "downloading"}>
          <div class="flex flex-col gap-0.5 pt-1 text-[11px]">
            <div class="flex items-center justify-between text-accent-text">
              <span>Downloading v{props.updateState.info?.version}...</span>
              <span class="font-mono">{props.updateState.progress}%</span>
            </div>
            <Show when={props.updateState.statusDetail}>
              <span class="text-[10px] text-text-muted font-mono">
                {props.updateState.statusDetail}
              </span>
            </Show>
          </div>
        </Show>

        <Show when={props.updateState.phase === "verifying"}>
          <div class="flex items-center gap-2 pt-1 text-accent-text text-[11px]">
            <RefreshCw size={12} class="animate-spin shrink-0" />
            <span>Verifying v{props.updateState.info?.version} signature...</span>
          </div>
        </Show>

        <Show when={props.updateState.phase === "installing"}>
          <div class="flex items-center gap-2 pt-1 text-emerald-400 text-[11px]">
            <RefreshCw size={12} class="animate-spin shrink-0" />
            <span>Installing v{props.updateState.info?.version}...</span>
          </div>
        </Show>

        <Show when={props.updateState.phase === "ready"}>
          <div class="flex items-center justify-between pt-1 border-t border-border-subtle">
            <div class="flex items-center gap-1.5 text-emerald-400 text-[11px]">
              <CheckCircle2 size={13} class="shrink-0" />
              <span>Update v{props.updateState.info?.version} ready</span>
            </div>
            <button
              onClick={props.onOpenUpdateModal}
              class="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-[10px] transition-colors cursor-pointer"
            >
              <span class="ui-trim">Restart & Update</span>
            </button>
          </div>
        </Show>

        <Show
          when={
            props.updateErrorVisible &&
            Boolean(props.updateState.errorMessage || props.updateState.lastCheckError)
          }
        >
          <div class="flex flex-col gap-2 pt-1">
            <div class="flex items-start justify-between gap-2 text-amber-400/90 text-[11px]">
              <div class="flex items-start gap-1.5 min-w-0">
                <AlertCircle size={13} class="shrink-0 mt-0.5 text-amber-400" />
                <span class="leading-relaxed">
                  {props.updateState.errorMessage || props.updateState.lastCheckError}
                </span>
              </div>
              <button
                type="button"
                onClick={props.onDismissUpdateError}
                class="text-text-muted hover:text-text-primary shrink-0 cursor-pointer"
                title="Dismiss"
              >
                <X size={12} />
              </button>
            </div>
            <div class="flex items-center gap-3">
              <Show when={props.updateState.canRetryDownload && props.updateState.info}>
                <button
                  type="button"
                  onClick={() => {
                    props.onDismissUpdateError();
                    void downloadAndStageUpdate();
                  }}
                  class="text-[11px] font-medium text-accent-text hover:underline cursor-pointer"
                >
                  Retry Download
                </button>
              </Show>
              <button
                type="button"
                onClick={() => openReleasesPage()}
                class="text-[11px] text-accent-text hover:underline cursor-pointer"
              >
                Open Releases Page
              </button>
            </div>
          </div>
        </Show>
      </div>
    </>
  );
};
