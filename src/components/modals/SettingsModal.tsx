import { Component } from "solid-js";
import { Settings, X } from "lucide-solid";
import { ModalShell } from "../ui/ModalShell";
import { GitHubAuthCard } from "../shared/GitHubAuthCard";
import { updateState } from "../../services/update/core";
import { getPlatformDisplayLabel } from "../../services/ui/settingsForm.ts";
import { useSettingsForm } from "../settings/useSettingsForm";
import { AppearanceSettings } from "../settings/AppearanceSettings";
import { AgentSettings } from "../settings/AgentSettings";
import { GeneralSettings } from "../settings/GeneralSettings";
import { UninstallPanel } from "../settings/UninstallPanel";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenUpdateModal?: () => void;
  isCompiling?: boolean;
  isUploading?: boolean;
  hasUnsavedChanges?: boolean;
}

export const SettingsModal: Component<SettingsModalProps> = (props) => {
  const form = useSettingsForm({
    isOpen: () => props.isOpen,
    onClose: props.onClose,
    isCompiling: () => props.isCompiling,
    isUploading: () => props.isUploading,
  });

  const platformLabel = () =>
    getPlatformDisplayLabel(
      typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      updateState().capabilities
    );

  return (
    <ModalShell
      isOpen={props.isOpen}
      onClose={props.onClose}
      preventClose={form.isUninstalling()}
      titleId="settings-modal-title"
      size="sm"
      class="max-w-md"
    >
      <div class="flex flex-col overflow-hidden text-text-primary font-sans">
        <div class="flex items-center justify-between px-5 py-3.5 border-b border-border-subtle bg-bg-surface">
          <div class="flex items-center gap-2">
            <Settings size={15} class="text-accent-text" aria-hidden="true" />
            <h3
              id="settings-modal-title"
              class="text-xs font-semibold uppercase tracking-wider text-text-secondary"
            >
              Settings
            </h3>
          </div>
          <button
            type="button"
            onClick={props.onClose}
            disabled={form.isUninstalling()}
            aria-label="Close settings"
            class="p-1 text-text-muted hover:text-text-primary hover:bg-bg-hover rounded transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none"
            title="Close (Esc)"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div class="p-5 flex flex-col gap-3.5 text-xs max-h-[75vh] overflow-y-auto overscroll-contain">
          <AppearanceSettings />

          <AgentSettings
            untilResolved={form.untilResolved()}
            maxAgentSteps={form.maxAgentSteps()}
            autoApproveLibs={form.autoApproveLibs()}
            onToggleUntilResolved={form.handleToggleUntilResolved}
            onMaxAgentStepsInput={form.handleMaxAgentStepsInput}
            onToggleAutoApproveLibs={form.handleToggleAutoApproveLibs}
          />

          <GitHubAuthCard variant="full" />

          <GeneralSettings
            updateState={updateState()}
            governancePolicy={form.governancePolicy()}
            policyError={form.policyError()}
            appVersion={form.appVersion()}
            updateErrorVisible={form.updateErrorVisible()}
            onDismissUpdateError={() => form.setUpdateErrorVisible(false)}
            onToggleAutoUpdate={form.handleToggleAutoUpdate}
            onToggleAirGapped={() => void form.handleToggleAirGapped()}
            onOpenUpdateModal={() => {
              props.onClose();
              props.onOpenUpdateModal?.();
            }}
          />

          <UninstallPanel
            showPanel={form.showUninstallPanel()}
            manifest={form.manifest()}
            removeToolchain={form.removeToolchain()}
            isUninstalling={form.isUninstalling()}
            uninstallError={form.uninstallError()}
            isHardwareBusy={Boolean(props.isCompiling || props.isUploading)}
            hasUnsavedChanges={Boolean(props.hasUnsavedChanges)}
            onOpenConfirm={() => void form.handleOpenUninstallConfirm()}
            onCancel={() => {
              form.setShowUninstallPanel(false);
              form.setUninstallError(null);
            }}
            onToggleRemoveToolchain={form.setRemoveToolchain}
            onExecute={() => void form.handleExecuteUninstall()}
          />
        </div>

        <div class="px-5 py-2.5 border-t border-border-subtle bg-bg-surface flex items-center justify-between text-[11px] text-text-muted">
          <span class="font-mono text-[10px]">
            {platformLabel()} •{" "}
            {form.editionInfo().edition === "full" ? "Full Edition" : "Community (Apache-2.0)"}
          </span>
          <button
            onClick={props.onClose}
            class="px-3 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-primary transition-colors text-xs font-medium cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
