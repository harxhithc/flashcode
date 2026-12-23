import { createSignal } from "solid-js";
import type { GitFileDiff } from "../services/git";
import type { SerialPortInfo } from "../services/hardware";
import type { ErrorTranslationResponse } from "../types/api.ts";

export interface PendingAiPrompt {
  nonce: number;
  prompt: string;
  rawErrorLogs?: string | undefined;
  backgroundContext?: string | undefined;
}

export interface PendingAgentDiff {
  fileName: string;
  originalCode: string;
  proposedCode: string;
  reason: string;
  onConfirm: (mergedCode: string) => void;
}

export interface ActiveGitDiff {
  diff: GitFileDiff;
  requestPath: string;
  sketchDir: string;
}

export interface OtaPasswordPromptState {
  port: SerialPortInfo;
  resolve: (password: string | null) => void;
}

export interface JumpToLineTarget {
  line: number;
  nonce: number;
}

/**
 * Holds overlay visibility, modal prompts, jump targets, and active diff state for the app shell.
 */
export function useAppOverlays() {
  const [isPortModalOpen, setIsPortModalOpen] = createSignal(false);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = createSignal(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = createSignal(false);
  const [activeError, setActiveError] = createSignal<ErrorTranslationResponse | null>(null);
  const [librarySearchSeed, setLibrarySearchSeed] = createSignal<string | undefined>(undefined);
  const [jumpToLineTarget, setJumpToLineTarget] = createSignal<JumpToLineTarget | null>(null);
  const [pendingAiPrompt, setPendingAiPrompt] = createSignal<PendingAiPrompt | null>(null);
  const [pendingAgentDiff, setPendingAgentDiff] = createSignal<PendingAgentDiff | null>(null);
  const [activeGitDiff, setActiveGitDiff] = createSignal<ActiveGitDiff | null>(null);
  const [otaPasswordPrompt, setOtaPasswordPrompt] = createSignal<OtaPasswordPromptState | null>(null);

  const requestOtaPassword = (port: SerialPortInfo): Promise<string | null> =>
    new Promise((resolve) => {
      setOtaPasswordPrompt({ port, resolve });
    });

  return {
    isPortModalOpen,
    setIsPortModalOpen,
    isUpdateModalOpen,
    setIsUpdateModalOpen,
    isSettingsModalOpen,
    setIsSettingsModalOpen,
    activeError,
    setActiveError,
    librarySearchSeed,
    setLibrarySearchSeed,
    jumpToLineTarget,
    setJumpToLineTarget,
    pendingAiPrompt,
    setPendingAiPrompt,
    pendingAgentDiff,
    setPendingAgentDiff,
    activeGitDiff,
    setActiveGitDiff,
    otaPasswordPrompt,
    setOtaPasswordPrompt,
    requestOtaPassword,
  };
}
