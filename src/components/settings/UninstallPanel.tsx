import { Component, Show } from "solid-js";
import type { UninstallManifest } from "../../services/system";

export interface UninstallPanelProps {
  showPanel: boolean;
  manifest: UninstallManifest | null;
  removeToolchain: boolean;
  isUninstalling: boolean;
  uninstallError: string | null;
  isHardwareBusy: boolean;
  hasUnsavedChanges: boolean;
  onOpenConfirm: () => void;
  onCancel: () => void;
  onToggleRemoveToolchain: (checked: boolean) => void;
  onExecute: () => void;
}

export const UninstallPanel: Component<UninstallPanelProps> = (props) => (
  <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex flex-col gap-3">
    <Show
      when={props.showPanel}
      fallback={
        <div class="flex items-center justify-between gap-3">
          <div class="flex flex-col gap-0.5">
            <span class="font-medium text-text-primary">Uninstall FlashCode</span>
            <span class="text-[11px] text-text-muted">
              Remove app, configs, caches, and saved secrets
            </span>
          </div>
          <button
            type="button"
            onClick={props.onOpenConfirm}
            disabled={props.isHardwareBusy}
            class="px-3 py-1.5 rounded-md bg-bg-hover hover:bg-border-strong text-danger-text border border-border-subtle transition-colors text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            Uninstall
          </button>
        </div>
      }
    >
      <div class="flex flex-col gap-2.5">
        <div class="flex items-baseline justify-between gap-3">
          <span class="font-medium text-text-primary shrink-0">Uninstall FlashCode</span>
          <Show when={props.manifest?.installType}>
            <span class="text-[11px] text-text-muted truncate">
              {props.manifest?.installType}
            </span>
          </Show>
        </div>

        <p class="text-[11px] text-text-muted leading-relaxed">
          Remove FlashCode, all app data, caches, and saved credentials? Personal sketches stay untouched.
          <Show when={props.manifest?.isDebPackage && !props.manifest?.isDevBuild}>
            {" "}Requires admin authentication.
          </Show>
        </p>

        <Show when={(props.manifest?.optionalToolchainPaths?.length ?? 0) > 0}>
          <label class="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={props.removeToolchain}
              onChange={(e) => props.onToggleRemoveToolchain(e.currentTarget.checked)}
              disabled={props.isUninstalling || Boolean(props.manifest?.isDevBuild)}
              class="accent-red-500 cursor-pointer"
            />
            <span class="text-[11px] text-text-secondary">
              Also wipe Arduino cores &amp; libraries (<span class="font-mono text-[10.5px]">.arduino15</span>)
            </span>
          </label>
        </Show>

        <Show when={props.hasUnsavedChanges}>
          <p class="text-[11px] text-amber-400">
            Save your open sketch changes before uninstalling.
          </p>
        </Show>

        <Show when={props.manifest?.isDevBuild}>
          <p class="text-[11px] text-amber-400">
            Development build detected — uninstall is disabled.
          </p>
        </Show>

        <Show when={props.uninstallError}>
          <p class="text-[11px] text-red-400 break-words">{props.uninstallError}</p>
        </Show>

        <div class="flex items-center justify-end gap-2 pt-0.5">
          <button
            type="button"
            onClick={props.onCancel}
            disabled={props.isUninstalling}
            class="px-3 py-1.5 rounded-md bg-bg-hover hover:bg-border-strong text-text-primary text-xs font-medium transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={props.onExecute}
            disabled={props.isUninstalling || Boolean(props.manifest?.isDevBuild)}
            class="px-3 py-1.5 rounded-md bg-red-500 hover:bg-red-400 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {props.isUninstalling
              ? props.manifest?.isDebPackage
                ? "Authenticating..."
                : "Uninstalling..."
              : "Uninstall & Exit"}
          </button>
        </div>
      </div>
    </Show>
  </div>
);
