import { chatWithFlash } from "../../../services/ai";
import { analyzeBoardMismatch } from "../../../services/boardDiagnostics";
import { getToolchainStatus, installOrUpdateCore } from "../../../services/cores.ts";
import { listDownloads } from "../../../services/downloads.ts";
import { extractPlatformId, getBaseFqbn } from "../../../services/fqbn.ts";
import type { BoardInfo } from "../../../services/hardware";
import { getErrorMessage, isTauri, sanitizeCppCode } from "../../../services/utils";
import { parseAgentResponse } from "../agentResponseParser";
import {
  MAX_AUTO_HEAL_ATTEMPTS,
  buildAutoHealPrompt,
  decideMissingCoreAction,
  extractCompilerErrorSnippet,
  findCrossArchMissingHeader,
  isEnvironmentCompileFailure,
} from "../agentVerifyHelper";
import type { AgentAction, ChatMessage } from "../types";
import { upsertActionInMessages } from "../../../services/ui/copilotStreamReducer";
import type { CopilotContextAccessors } from "./useAgentChat";

export interface UseAgentActionsOptions extends CopilotContextAccessors {
  chatMessages: () => ChatMessage[];
  setIsThinking: (val: boolean) => void;
  activeFileName: () => string | undefined;
  sketchFiles: () => { name: string; content: string }[] | undefined;
  onCompile: (
    overrideCode?: string,
    opts?: { suppressErrorCard?: boolean; boardOverride?: BoardInfo; signal?: AbortSignal | undefined }
  ) => Promise<{
    success: boolean;
    elapsed_ms: number;
    stdout: string;
    stderr: string;
    error?: string;
  }>;
  onSwitchBoard?:
    | ((fqbnHint: string, opts?: { skipPrewarm?: boolean; openDrawerOnMiss?: boolean }) => BoardInfo | null)
    | undefined;
  onUpload: (
    overrideCode?: string,
    forcedSpeed?: number | string,
    signal?: AbortSignal | undefined
  ) => Promise<{
    success: boolean;
    elapsed_ms: number;
    stdout: string;
    stderr: string;
    error?: string;
  }>;
  registerAbortController?: () => AbortController;
  clearAbortController?: (controller: AbortController) => void;
  getReviewCodeDiff: () =>
    | ((req: {
        fileName: string;
        originalCode: string;
        proposedCode: string;
        reason: string;
        onConfirm: (mergedCode: string) => void;
      }) => void)
    | undefined;
}

export function useAgentActions(options: UseAgentActionsOptions) {
  const upsertMessageAction = (msgId: string, action: AgentAction) => {
    options.setChatMessages((prev) => upsertActionInMessages(prev, msgId, action));
  };

  const runUploadAction = async (msgId: string, targetCode: string, signal?: AbortSignal) => {
    const flashActionId = `act-flash-${Date.now()}`;
    if (signal?.aborted) {
      upsertMessageAction(msgId, {
        id: flashActionId,
        type: "flash",
        status: "failed",
        label: "Upload cancelled",
      });
      return;
    }
    upsertMessageAction(msgId, {
      id: flashActionId,
      type: "flash",
      status: "running",
      label: "Uploading firmware to microcontroller...",
    });
    const flashResult = await options.onUpload(targetCode, undefined, signal);
    if (signal?.aborted || flashResult.error === "Cancelled") {
      upsertMessageAction(msgId, {
        id: flashActionId,
        type: "flash",
        status: "failed",
        label: "Upload cancelled",
      });
      return;
    }
    upsertMessageAction(msgId, {
      id: flashActionId,
      type: "flash",
      status: flashResult.success ? "success" : "failed",
      label: flashResult.success ? "Uploaded to board" : "Upload failed",
      elapsed_ms: flashResult.elapsed_ms,
      error: flashResult.stderr || flashResult.error,
    });
  };

  const runVerifyAndHealLoop = async (params: {
    msgId: string;
    editActionId?: string | undefined;
    initialCode?: string | undefined;
    userGoal: string;
    attachmentContext: string;
    shouldFlash: boolean;
    requestedBoardFqbn?: string | null | undefined;
    signal?: AbortSignal | undefined;
  }) => {
    const compileActionId = `act-comp-${Date.now()}`;
    const fileLabel = options.activeFileName() || "sketch.ino";
    let workingCode = params.initialCode;
    let activeBoard = options.selectedBoard() ?? null;
    let boardOverride: BoardInfo | undefined;

    if (params.signal?.aborted) {
      upsertMessageAction(params.msgId, {
        id: compileActionId,
        type: "compile",
        status: "failed",
        label: "Verification cancelled",
      });
      return;
    }

    const codeForCheck = workingCode ?? options.currentCode() ?? "";
    const mismatch = analyzeBoardMismatch(codeForCheck, activeBoard, params.userGoal);
    const desiredBoardFqbn = params.requestedBoardFqbn?.trim() || mismatch?.suggestedFqbn || "";
    if (
      desiredBoardFqbn &&
      getBaseFqbn(desiredBoardFqbn).toLowerCase() !== getBaseFqbn(activeBoard?.fqbn || "").toLowerCase()
    ) {
      if (options.onSwitchBoard) {
        const switched = options.onSwitchBoard(desiredBoardFqbn, {
          skipPrewarm: true,
          openDrawerOnMiss: false,
        });
        if (!switched) {
          upsertMessageAction(params.msgId, {
            id: compileActionId,
            type: "compile",
            status: "failed",
            label: `Board '${desiredBoardFqbn}' is not installed`,
            error: `Skipped compiling on ${activeBoard?.name || "the current board"} to avoid rewriting your sketch. Install/select '${desiredBoardFqbn}' in Board Manager and verify.`,
          });
          return;
        }
        activeBoard = switched;
        boardOverride = switched;
        upsertMessageAction(params.msgId, {
          id: `act-board-${Date.now()}`,
          type: "compile",
          status: "success",
          label: `Switched board to ${switched.name}`,
        });
      }
    }

    const targetFqbn = boardOverride?.fqbn || activeBoard?.fqbn || "";
    const targetPlatformId = extractPlatformId(targetFqbn);
    if (isTauri() && targetPlatformId) {
      const status = await getToolchainStatus().catch(() => null);
      if (params.signal?.aborted) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: "Verification cancelled",
        });
        return;
      }
      const downloads =
        status?.arduinoCliAvailable &&
        !status.airGappedMode &&
        !status.installedCores.includes(targetPlatformId)
          ? await listDownloads().catch(() => ({ items: [], totalStagedBytes: 0 }))
          : { items: [], totalStagedBytes: 0 };
      if (params.signal?.aborted) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: "Verification cancelled",
        });
        return;
      }
      const decision = decideMissingCoreAction({
        targetFqbn,
        status,
        downloads: downloads.items,
        shouldFlash: params.shouldFlash,
      });
      if (decision) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "success",
          label: decision.actionLabel,
        });
        options.setChatMessages((prev) =>
          prev.map((m) =>
            m.id === params.msgId && !m.text.includes(decision.noticeText)
              ? { ...m, text: `${m.text.trimEnd()}\n\n*${decision.noticeText}*` }
              : m
          )
        );
        if (decision.kind === "start-download") {
          void installOrUpdateCore(decision.platformId, undefined, undefined, targetFqbn, false).catch(
            (err: unknown) => {
              const msg = getErrorMessage(err);
              if (/paused|cancel|deleted/i.test(msg)) return;
              upsertMessageAction(params.msgId, {
                id: compileActionId,
                type: "compile",
                status: "failed",
                label: `Failed to download ${decision.platformId}`,
                error: msg,
              });
            }
          );
        }
        return;
      }
    }

    for (let attempt = 0; attempt <= MAX_AUTO_HEAL_ATTEMPTS; attempt++) {
      if (params.signal?.aborted) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: "Verification cancelled",
        });
        return;
      }

      upsertMessageAction(params.msgId, {
        id: compileActionId,
        type: "compile",
        status: "running",
        label:
          attempt === 0
            ? "Auto-verifying with compiler..."
            : `Re-verifying auto-fix (${attempt}/${MAX_AUTO_HEAL_ATTEMPTS})...`,
      });

      const isFinalAttempt = attempt >= MAX_AUTO_HEAL_ATTEMPTS;
      const compResult = await options.onCompile(workingCode, {
        suppressErrorCard: !isFinalAttempt,
        ...(boardOverride ? { boardOverride } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });

      if (params.signal?.aborted || compResult.error === "Cancelled") {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: "Verification cancelled",
        });
        return;
      }

      if (compResult.success) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "success",
          label:
            attempt > 0
              ? `Verified clean after ${attempt} auto-fix${attempt > 1 ? "es" : ""}`
              : "Verified with zero errors",
          elapsed_ms: compResult.elapsed_ms,
        });
        if (attempt > 0 && params.editActionId && workingCode !== undefined) {
          const prevAction = options
            .chatMessages()
            .find((m) => m.id === params.msgId)
            ?.actions?.find((a) => a.id === params.editActionId);
          upsertMessageAction(params.msgId, {
            id: params.editActionId,
            type: "edit_code",
            status: "success",
            label: `Updated ${fileLabel} (auto-fixed)`,
            previousCode: prevAction?.previousCode,
            appliedCode: workingCode,
          });
        }
        if (params.shouldFlash) {
          await runUploadAction(
            params.msgId,
            workingCode ?? options.currentCode() ?? "",
            params.signal
          );
        }
        return;
      }

      const errSnippet = extractCompilerErrorSnippet(
        compResult.stderr,
        compResult.error,
        compResult.stdout
      );
      const retryMismatch = analyzeBoardMismatch(workingCode ?? "", activeBoard, params.userGoal);
      const crossArch =
        findCrossArchMissingHeader(compResult.stderr, activeBoard) ??
        (retryMismatch
          ? { header: "architecture mismatch", suggestedFqbn: retryMismatch.suggestedFqbn }
          : null);
      if (crossArch) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: `Wrong board for sketch (${crossArch.suggestedFqbn})`,
          elapsed_ms: compResult.elapsed_ms,
          error: `Stopped auto-fix to avoid rewriting your code for ${activeBoard?.name || "the wrong board"}. Switch to ${crossArch.suggestedFqbn} and verify.\n${errSnippet}`,
        });
        return;
      }
      if (
        isFinalAttempt ||
        isEnvironmentCompileFailure(compResult.stderr, compResult.error) ||
        workingCode === undefined
      ) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: "Compiler verification failed",
          elapsed_ms: compResult.elapsed_ms,
          error: errSnippet,
        });
        return;
      }

      const healPass = attempt + 1;
      upsertMessageAction(params.msgId, {
        id: compileActionId,
        type: "compile",
        status: "running",
        label: `Compiler error detected — auto-fixing (${healPass}/${MAX_AUTO_HEAL_ATTEMPTS})...`,
      });

      const healRes = await chatWithFlash(
        buildAutoHealPrompt(params.userGoal, errSnippet, healPass, MAX_AUTO_HEAL_ATTEMPTS),
        workingCode,
        activeBoard,
        options.selectedPort(),
        undefined,
        {
          attachmentContext: params.attachmentContext,
          activeFileName: fileLabel,
          files: options.sketchFiles(),
          ...(params.signal ? { signal: params.signal } : {}),
        }
      );

      if (params.signal?.aborted || healRes.error === "Aborted by user.") {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: "Verification cancelled",
        });
        return;
      }

      const healParsed = parseAgentResponse(healRes.reply || "", "fix compiler error");
      const healFiles = healParsed.proposedFiles;
      let candidate = "";
      const applyFileEdit = options.getApplyFileEdit();
      if (healFiles.length > 0) {
        for (const hf of healFiles) {
          const clean = sanitizeCppCode(hf.content);
          if (!clean) continue;
          const target = hf.path || fileLabel;
          const isTargetActive =
            !hf.path ||
            target === fileLabel ||
            target.endsWith(`/${fileLabel}`) ||
            fileLabel.endsWith(`/${target}`);
          if (isTargetActive) {
            candidate = clean;
          }
          if (applyFileEdit) {
            await applyFileEdit(target, clean, `Auto-fixed ${target} (pass ${healPass})`);
          } else if (isTargetActive) {
            options.onApplyCode(clean, `Auto-fixed compiler errors (pass ${healPass})`);
          }
        }
        if (!candidate) {
          candidate = workingCode;
        }
      } else {
        candidate = healParsed.proposedCode ? sanitizeCppCode(healParsed.proposedCode) : "";
        if (candidate) {
          options.onApplyCode(candidate, `Auto-fixed compiler errors (pass ${healPass})`);
        }
      }
      if (!candidate) {
        upsertMessageAction(params.msgId, {
          id: compileActionId,
          type: "compile",
          status: "failed",
          label: healRes.error
            ? "Auto-fix halted (provider limit)"
            : "Auto-fix could not produce a valid patch",
          error: errSnippet,
        });
        return;
      }

      workingCode = candidate;
      if (params.editActionId) {
        const prevAction = options
          .chatMessages()
          .find((m) => m.id === params.msgId)
          ?.actions?.find((a) => a.id === params.editActionId);
        upsertMessageAction(params.msgId, {
          id: params.editActionId,
          type: "edit_code",
          status: "running",
          label: `Refining ${fileLabel} (pass ${healPass})...`,
          previousCode: prevAction?.previousCode,
          appliedCode: workingCode,
        });
      }
    }
  };

  const openCodeDiffReview = (
    targetMsgId: string,
    actionId: string,
    originalCode: string,
    proposedCode: string,
    reason: string,
    followUp?: {
      userGoal: string;
      attachmentContext: string;
      shouldFlash: boolean;
    },
    filePath?: string
  ) => {
    const review = options.getReviewCodeDiff();
    if (!review) return;
    const displayFile = filePath || options.activeFileName() || "sketch.ino";
    review({
      fileName: displayFile,
      originalCode,
      proposedCode,
      reason,
      onConfirm: (mergedCode: string) => {
        void (async () => {
          const applyFileEdit = options.getApplyFileEdit();
          if (filePath && applyFileEdit) {
            await applyFileEdit(filePath, mergedCode, "Applied reviewed AI modifications");
          } else {
            options.onApplyCode(mergedCode, "Applied reviewed AI modifications");
          }
          upsertMessageAction(targetMsgId, {
            id: actionId,
            type: "edit_code",
            status: "success",
            filePath,
            previousCode: originalCode,
            appliedCode: mergedCode,
            label: `Updated ${displayFile}`,
          });
          const activeName = options.activeFileName() || "sketch.ino";
          const isEditingActiveFile =
            !filePath ||
            filePath === activeName ||
            filePath.endsWith(`/${activeName}`) ||
            activeName.endsWith(`/${filePath}`);
          const controller = options.registerAbortController?.();
          options.setIsThinking(true);
          try {
            await runVerifyAndHealLoop({
              msgId: targetMsgId,
              editActionId: actionId,
              initialCode: isEditingActiveFile ? mergedCode : undefined,
              userGoal: followUp?.userGoal ?? "Verify accepted sketch modifications",
              attachmentContext: followUp?.attachmentContext ?? "",
              shouldFlash: followUp?.shouldFlash ?? false,
              signal: controller?.signal,
            });
          } finally {
            if (controller) options.clearAbortController?.(controller);
            options.setIsThinking(false);
          }
        })();
      },
    });
  };

  const handleRevertCode = (action: AgentAction) => {
    if (action.previousCode !== undefined) {
      options.onApplyCode(action.previousCode, "Reverted AI changes to previous version");
    }
  };

  return {
    upsertMessageAction,
    runUploadAction,
    runVerifyAndHealLoop,
    openCodeDiffReview,
    handleRevertCode,
  };
}
