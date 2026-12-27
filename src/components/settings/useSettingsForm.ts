import { createEffect, createSignal, onCleanup, onMount, type Accessor } from "solid-js";
import { getVersion } from "@tauri-apps/api/app";
import {
  checkHardwareSafety,
  ensureUpdaterCapabilities,
  updateState,
} from "../../services/update/core";
import {
  isAutoUpdateEnabled,
  setAutoUpdateEnabled,
} from "../../services/update/lifecycle";
import {
  getUninstallManifest,
  performFullUninstall,
  type UninstallManifest,
} from "../../services/system";
import {
  COMMUNITY_EDITION,
  getBuildEdition,
  type BuildEditionInfo,
} from "../../services/edition";
import {
  refreshGovernancePolicy,
  setAirGappedMode,
  useGovernancePolicy,
} from "../../services/policy";
import { getErrorMessage } from "../../services/utils";
import {
  SETTINGS_KEYS,
  getNumberSetting,
  setBooleanSetting,
  setNumberSetting,
} from "../../services/settingsStore";
import {
  DEFAULT_MAX_AGENT_STEPS,
  MAX_AGENT_STEPS_CAP,
  MIN_AGENT_STEPS,
  clampMaxAgentSteps,
  getConfiguredAgentUntilResolved,
  getConfiguredAutoApproveLibraries,
} from "../../services/agent/toolPolicy";
import { refreshGitHubSession } from "../../services/githubAuth";
import { getStoredConfig } from "../../services/aiConfigStore";
import {
  normalizeNumericSetting,
  shouldShowUpdateErrorBanner,
} from "../../services/ui/settingsForm.ts";

export interface UseSettingsFormOptions {
  isOpen: Accessor<boolean>;
  onClose: () => void;
  isCompiling: Accessor<boolean | undefined>;
  isUploading: Accessor<boolean | undefined>;
}

/**
 * Owns reactive form state, Escape key listener cleanup, update error auto-dismiss,
 * governance actions, and uninstall workflow for SettingsModal.
 */
export function useSettingsForm(options: UseSettingsFormOptions) {
  const governancePolicy = useGovernancePolicy();
  const [policyError, setPolicyError] = createSignal<string | null>(null);
  const [appVersion, setAppVersion] = createSignal("0.1.0");
  const [showUninstallPanel, setShowUninstallPanel] = createSignal(false);
  const [manifest, setManifest] = createSignal<UninstallManifest | null>(null);
  const [removeToolchain, setRemoveToolchain] = createSignal(false);
  const [isUninstalling, setIsUninstalling] = createSignal(false);
  const [uninstallError, setUninstallError] = createSignal<string | null>(null);
  const [untilResolved, setUntilResolved] = createSignal<boolean>(
    getConfiguredAgentUntilResolved()
  );
  const [maxAgentSteps, setMaxAgentSteps] = createSignal<number>(
    clampMaxAgentSteps(
      getNumberSetting(
        SETTINGS_KEYS.AGENT_MAX_STEPS,
        DEFAULT_MAX_AGENT_STEPS,
        MIN_AGENT_STEPS,
        MAX_AGENT_STEPS_CAP
      )
    )
  );
  const [autoApproveLibs, setAutoApproveLibs] = createSignal<boolean>(
    getConfiguredAutoApproveLibraries()
  );
  const [updateErrorVisible, setUpdateErrorVisible] = createSignal(false);
  const [editionInfo, setEditionInfo] = createSignal<BuildEditionInfo>(COMMUNITY_EDITION);

  onMount(async () => {
    void refreshGovernancePolicy();
    void refreshGitHubSession();
    void ensureUpdaterCapabilities();
    void getBuildEdition().then(setEditionInfo);
    try {
      const v = await getVersion();
      if (v) setAppVersion(v);
    } catch {}
  });

  createEffect(() => {
    if (!options.isOpen()) {
      setShowUninstallPanel(false);
      setRemoveToolchain(false);
      setUninstallError(null);
      setUpdateErrorVisible(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isUninstalling()) {
        e.preventDefault();
        options.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  createEffect(() => {
    const s = updateState();
    const isErr = shouldShowUpdateErrorBanner({
      isOpen: options.isOpen(),
      phase: s.phase,
      autoUpdateEnabled: s.autoUpdateEnabled,
      lastCheckStatus: s.lastCheckStatus,
      lastCheckError: s.lastCheckError,
    });

    if (isErr) {
      setUpdateErrorVisible(true);
      return undefined;
    }
    if (!s.autoUpdateEnabled && s.phase !== "error") {
      setUpdateErrorVisible(false);
    } else if (s.phase !== "error" && s.lastCheckStatus !== "error") {
      setUpdateErrorVisible(false);
    }
    return undefined;
  });

  const handleToggleUntilResolved = () => {
    const next = !untilResolved();
    setUntilResolved(next);
    setBooleanSetting(SETTINGS_KEYS.AGENT_RUN_UNTIL_RESOLVED, next);
  };

  const handleMaxAgentStepsInput = (raw: string) => {
    const next = clampMaxAgentSteps(
      normalizeNumericSetting(raw, maxAgentSteps(), MIN_AGENT_STEPS, MAX_AGENT_STEPS_CAP)
    );
    setMaxAgentSteps(next);
    setNumberSetting(SETTINGS_KEYS.AGENT_MAX_STEPS, next);
  };

  const handleToggleAutoApproveLibs = () => {
    const next = !autoApproveLibs();
    setAutoApproveLibs(next);
    setBooleanSetting(SETTINGS_KEYS.AGENT_AUTO_APPROVE_LIBRARIES, next);
  };

  const handleToggleAutoUpdate = () => {
    if (governancePolicy().lockedByAdmin || governancePolicy().disableAutoUpdate) return;
    setAutoUpdateEnabled(!isAutoUpdateEnabled());
  };

  const handleToggleAirGapped = async () => {
    if (governancePolicy().lockedByAdmin) return;
    setPolicyError(null);
    try {
      await setAirGappedMode(!governancePolicy().airGappedMode);
    } catch (e: unknown) {
      setPolicyError(getErrorMessage(e) || "Failed to update governance policy.");
    }
  };

  const handleOpenUninstallConfirm = async () => {
    setUninstallError(null);
    setRemoveToolchain(false);
    setShowUninstallPanel(true);
    const info = await getUninstallManifest();
    setManifest(info);
  };

  const handleExecuteUninstall = async () => {
    const safety = checkHardwareSafety(Boolean(options.isCompiling()), Boolean(options.isUploading()));
    if (!safety.safe) {
      setUninstallError(safety.reason || "Cannot uninstall while hardware operation is running.");
      return;
    }

    setIsUninstalling(true);
    setUninstallError(null);
    try {
      const extraSecretKeys = Object.keys(getStoredConfig().providers ?? {});
      await performFullUninstall({
        removeArduinoToolchain: removeToolchain(),
        extraSecretKeys,
      });
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {
        // Ignore storage errors while tearing down webview
      }
    } catch (e: unknown) {
      setUninstallError(getErrorMessage(e) || "Failed to initiate uninstallation.");
      setIsUninstalling(false);
    }
  };

  return {
    governancePolicy,
    policyError,
    appVersion,
    showUninstallPanel,
    setShowUninstallPanel,
    manifest,
    removeToolchain,
    setRemoveToolchain,
    isUninstalling,
    uninstallError,
    setUninstallError,
    untilResolved,
    maxAgentSteps,
    autoApproveLibs,
    updateErrorVisible,
    setUpdateErrorVisible,
    editionInfo,
    handleToggleUntilResolved,
    handleMaxAgentStepsInput,
    handleToggleAutoApproveLibs,
    handleToggleAutoUpdate,
    handleToggleAirGapped,
    handleOpenUninstallConfirm,
    handleExecuteUninstall,
  };
}
