import type { Accessor, Setter } from "solid-js";
import type { ActiveTab } from "../components/Sidebar";
import type { OpenFileItem } from "../components/TopBar";
import { saveFileDirect } from "../services/fs";
import { sanitizeCppCode } from "../services/utils";
import { getDirName, joinPath, normalizeSlashes } from "../services/pathUtils.ts";
import { persistWorkspaceSession } from "./fileSessionHelpers";
import type { BoardInfo } from "../services/hardware";
import type { ErrorTranslationResponse } from "../types/api.ts";
import type { JumpToLineTarget, PendingAiPrompt } from "./useAppOverlays";

export interface AppActionsOptions {
  activeTab: Accessor<ActiveTab>;
  updateActiveTab: (tab: ActiveTab) => void;
  isAiOpen: Accessor<boolean>;
  updateAiOpen: (open: boolean) => void;
  setAiViewMode: (mode: "chat" | "providers" | "history") => void;
  setIsSettingsModalOpen: Setter<boolean>;
  activeError: Accessor<ErrorTranslationResponse | null>;
  setActiveError: Setter<ErrorTranslationResponse | null>;
  setJumpToLineTarget: Setter<JumpToLineTarget | null>;
  setPendingAiPrompt: Setter<PendingAiPrompt | null>;
  activeSketchDir: Accessor<string>;
  selectedBoard: Accessor<BoardInfo | null>;
  openFiles: Accessor<OpenFileItem[]>;
  setOpenFiles: Setter<OpenFileItem[]>;
  activeFileName: Accessor<string>;
  setActiveFileName: Setter<string>;
  activeFilePath: Accessor<string>;
  setActiveFilePath: Setter<string>;
  setActiveFileId: Setter<string>;
  code: Accessor<string>;
  setCode: Setter<string>;
  setIsDirty: Setter<boolean>;
  handleSelectFileTab: (file: OpenFileItem) => void;
  openFileByPath: (filePath: string, fileName: string) => Promise<void>;
  upsertAgentFileTab: (
    fileNameOrRel: string,
    newContent: string,
    opts?: { absPath?: string; dirty?: boolean }
  ) => void;
  syncOpenFilesWithDisk: (targetPaths?: string[]) => Promise<void>;
  checkDependencies: (code: string, files?: OpenFileItem[]) => void;
  schedulePinScan: (delayMs?: number, force?: boolean, codeOverride?: string) => void;
  scheduleSourceRefresh: (delayMs?: number, opts?: { silent?: boolean }) => void;
  onCodeInput: (newCode: string) => void;
  addLog: (msg: string) => void;
}

/**
 * Coordinates cross-subsystem editor/agent actions (jump-to-line, AI patches,
 * compiler error explanation, and sidebar tab routing).
 */
export function useAppActions(options: AppActionsOptions) {
  const handleJumpToPin = (file: string, line: number) => {
    const match = options.openFiles().find((f) => {
      if (f.name === file) return true;
      if (!f.path) return false;
      return normalizeSlashes(f.path).endsWith(`/${file}`);
    });
    if (match) {
      options.handleSelectFileTab(match);
    } else if (options.activeSketchDir()) {
      void options.openFileByPath(joinPath(options.activeSketchDir(), file), file);
    }
    options.setJumpToLineTarget({ line, nonce: Date.now() });
  };

  const handleApplyCode = (rawCode: string, reason?: string) => {
    const cleanCode = sanitizeCppCode(rawCode);
    if (!cleanCode) return;

    if (options.openFiles().length === 0) {
      const newFile: OpenFileItem = {
        id: `sketch-${Date.now()}`,
        name: "sketch.ino",
        path: "",
        content: cleanCode,
        isDirty: true,
      };
      options.setOpenFiles([newFile]);
      options.setActiveFileId(newFile.id);
      options.setActiveFilePath(newFile.path);
      options.setActiveFileName(newFile.name);
      options.setCode(cleanCode);
      options.setIsDirty(true);
      options.checkDependencies(cleanCode);
      persistWorkspaceSession([newFile], newFile.id);
      options.addLog(
        `[Flash Agent] Created sketch.ino and applied code: ${reason || "Applied code update"}.`
      );
      return;
    }
    options.onCodeInput(cleanCode);
    options.addLog(`[Flash Agent] ${reason || "Applied code update to active sketch"}.`);
  };

  const handleApplyAgentFileEdit = async (filePath: string, rawCode: string, reason?: string) => {
    const cleanCode = sanitizeCppCode(rawCode);
    if (!cleanCode) return;
    const normRel = normalizeSlashes(filePath).replace(/^\/+/, "");
    const activeName = options.activeFileName();
    const activePath = normalizeSlashes(options.activeFilePath());
    const isActiveFile =
      normRel === activeName ||
      (activePath && (activePath === normRel || activePath.endsWith(`/${normRel}`)));

    const dir = options.activeSketchDir();
    if (dir) {
      const absTarget = joinPath(dir, normRel);
      await saveFileDirect(absTarget, cleanCode);
      options.upsertAgentFileTab(normRel, cleanCode, { absPath: absTarget, dirty: false });
      await options.syncOpenFilesWithDisk([absTarget]);
      if (isActiveFile) {
        options.setCode(cleanCode);
        options.setIsDirty(false);
        options.checkDependencies(cleanCode, options.openFiles());
        options.schedulePinScan(50, true, cleanCode);
      }
      options.scheduleSourceRefresh(40, { silent: true });
      options.addLog(`[Flash Agent] ${reason || `Updated ${normRel}`}.`);
      return;
    }

    if (isActiveFile) {
      handleApplyCode(cleanCode, reason);
    } else {
      options.upsertAgentFileTab(normRel, cleanCode, { dirty: true });
      options.addLog(`[Flash Agent] ${reason || `Created ${normRel}`}.`);
    }
  };

  const handleExplainWithFlashAgent = async (rawErrorLogs: string) => {
    const board = options.selectedBoard();
    const boardLabel = board
      ? `${board.name} (${board.fqbn})`
      : "selected target board";
    options.setAiViewMode("chat");
    options.updateAiOpen(true);
    const { formatCompactCompilerErrorSummary } = await import(
      "../components/ai/agentVerifyHelper"
    );
    options.setPendingAiPrompt({
      nonce: Date.now(),
      prompt: formatCompactCompilerErrorSummary(boardLabel, rawErrorLogs),
      rawErrorLogs,
    });
  };

  const handleApplyFix = (rawFixCode: string) => {
    const fixCode = sanitizeCppCode(rawFixCode);
    const err = options.activeError();
    if (err?.line_number) {
      const lineNum = err.line_number;
      const lines = options.code().split("\n");
      if (lineNum > 0 && lineNum <= lines.length) {
        lines[lineNum - 1] = fixCode;
        options.onCodeInput(lines.join("\n"));
      } else {
        options.onCodeInput(`${fixCode}\n${options.code()}`);
      }
    } else {
      options.onCodeInput(`${fixCode}\n${options.code()}`);
    }
    options.addLog("[Flash AI] Applied suggested fix to editor.");
    options.setActiveError(null);
  };

  const handleInsertCode = (rawCode: string) => {
    const cleanCode = sanitizeCppCode(rawCode);
    options.onCodeInput(`${options.code().trimEnd()}\n\n${cleanCode}\n`);
    options.addLog("[Flash AI] Inserted code snippet into editor.");
  };

  const handleTabChange = (tab: ActiveTab) => {
    if (tab === "settings") {
      options.setIsSettingsModalOpen(true);
      return;
    }
    if (tab === "ai") {
      const nextOpen = !options.isAiOpen();
      if (nextOpen) options.setAiViewMode("chat");
      options.updateAiOpen(nextOpen);
      return;
    }
    options.updateActiveTab(tab);
  };

  const getActiveSketchDirFromPath = (filePath: string) => {
    const p = filePath.trim();
    return p ? getDirName(p) : "";
  };

  return {
    handleJumpToPin,
    handleApplyCode,
    handleApplyAgentFileEdit,
    handleExplainWithFlashAgent,
    handleApplyFix,
    handleInsertCode,
    handleTabChange,
    getActiveSketchDirFromPath,
  };
}
