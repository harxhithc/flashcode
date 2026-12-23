import { chatWithFlash, type ChatFlashOptions } from "../../../services/ai";
import type { AiChatImage, AutonomyMode } from "../../../services/attachments/limits";
import type { ThinkingPreference } from "../../../services/settingsStore";
import type { BoardInfo } from "../../../services/hardware";
import { sanitizeCppCode } from "../../../services/utils";
import { createStreamingThinkParser, parseAgentResponse } from "../agentResponseParser";
import { resolveEffectiveUserGoal } from "../agentVerifyHelper";
import type { AgentAction } from "../types";
import type { CopilotContextAccessors, CopilotEditCallbacks } from "./useAgentChat";

export interface RunDirectChatTurnDeps extends CopilotContextAccessors, CopilotEditCallbacks {
  activeSupportsThinkingToggle: () => boolean;
  thinkingMode: () => ThinkingPreference;
  autonomyMode: () => AutonomyMode;
  sketchFiles: () => { name: string; content: string }[] | undefined;
  getReviewCodeDiffEnabled: () => boolean;
  refreshConfig: () => Promise<void>;
  setStreamNotice: (val: string | null) => void;
  scrollToBottom: (behavior?: ScrollBehavior, force?: boolean) => void;
  onSwitchBoard?:
    | ((fqbnHint: string, opts?: { skipPrewarm?: boolean; openDrawerOnMiss?: boolean }) => BoardInfo | null)
    | undefined;
  runUploadAction: (msgId: string, targetCode: string, signal?: AbortSignal) => Promise<void>;
}

export async function executeDirectChatTurnImpl(
  deps: RunDirectChatTurnDeps,
  opts: {
    text: string;
    effectiveActiveFileName: string;
    previousTurns: Array<{ role: string; content: string }>;
    attachmentContext: string;
    images: AiChatImage[];
    controller: AbortController;
  }
) {
  const supportsToggle = deps.activeSupportsThinkingToggle();
  const flashThinkingMode: "off" | "low" | "medium" | "high" | "auto" = !supportsToggle
    ? "auto"
    : deps.thinkingMode() === "off"
      ? "off"
      : deps.thinkingMode() === "on"
        ? "medium"
        : "auto";
  const chatOptions: ChatFlashOptions = {
    attachmentContext: opts.attachmentContext,
    images: opts.images,
    signal: opts.controller.signal,
    activeFileName: opts.effectiveActiveFileName,
    files: deps.sketchFiles(),
    ...(supportsToggle ? { thinkingMode: flashThinkingMode } : {}),
  };
  const res = await chatWithFlash(
    opts.text,
    deps.currentCode() || "",
    deps.selectedBoard(),
    deps.selectedPort(),
    opts.previousTurns,
    chatOptions
  );
  deps.setStreamNotice(null);
  if (opts.controller.signal.aborted || res.error === "Aborted by user.") {
    deps.setChatMessages((prev) => [
      ...prev,
      {
        id: String(Date.now() + 1),
        role: "flash",
        text: "Stopped by user.",
        providerName: res.providerName,
        model: res.model,
      },
    ]);
    setTimeout(() => deps.scrollToBottom("smooth", true), 40);
    return;
  }

  const replyRaw = res.reply || "";
  let replyReasoning = "";
  if (/<think>/i.test(replyRaw)) {
    const thinkExtractor = createStreamingThinkParser();
    const a = thinkExtractor.push(replyRaw);
    const b = thinkExtractor.flush();
    replyReasoning = `${a.reasoningDelta}${b.reasoningDelta}`.trim();
  }
  const parsed = parseAgentResponse(replyRaw, opts.text);
  const actions: AgentAction[] = [];
  const previousCode = deps.currentCode() || "";
  const parsedFiles = parsed.proposedFiles
    .map((pf) => ({ path: pf.path, content: sanitizeCppCode(pf.content) }))
    .filter((pf) => Boolean(pf.content));
  const appliedCode = parsed.proposedCode ? sanitizeCppCode(parsed.proposedCode) : "";
  const { hasCompile, hasFlash, targetBoardFqbn, summaryText: cleanReply } = parsed;
  const effectiveUserGoal = resolveEffectiveUserGoal(opts.text, opts.previousTurns);
  const editActionId = `act-edit-${Date.now()}`;
  const isMultiFileReply =
    parsedFiles.length > 1 || (parsedFiles.length === 1 && Boolean(parsedFiles[0]?.path));
  const deferredToReview =
    Boolean(appliedCode) &&
    !isMultiFileReply &&
    deps.autonomyMode() === "review" &&
    deps.getReviewCodeDiffEnabled();
  let activeUpdatedCode = "";
  if (isMultiFileReply) {
    const applyFileEdit = deps.getApplyFileEdit();
    for (let i = 0; i < parsedFiles.length; i++) {
      const pf = parsedFiles[i]!;
      const targetPath = pf.path || opts.effectiveActiveFileName;
      const isTargetActive =
        !pf.path ||
        targetPath === opts.effectiveActiveFileName ||
        targetPath.endsWith(`/${opts.effectiveActiveFileName}`) ||
        opts.effectiveActiveFileName.endsWith(`/${targetPath}`);
      if (isTargetActive) activeUpdatedCode = pf.content;
      if (applyFileEdit) {
        await applyFileEdit(targetPath, pf.content, `AI Agent updated ${targetPath}`);
      } else if (isTargetActive) {
        deps.onApplyCode(pf.content, `AI Agent modified ${targetPath}`);
      }
      actions.push({
        id: i === 0 ? editActionId : `${editActionId}-${i}`,
        type: "edit_code",
        status: "success",
        filePath: targetPath,
        label: `Updated ${targetPath}`,
        previousCode: isTargetActive ? previousCode : "",
        appliedCode: pf.content,
      });
    }
  } else if (appliedCode) {
    activeUpdatedCode = appliedCode;
    if (deferredToReview) {
      actions.push({
        id: editActionId,
        type: "edit_code",
        status: "running",
        label: `Review proposed ${opts.effectiveActiveFileName}`,
        previousCode,
        appliedCode,
      });
    } else {
      deps.onApplyCode(appliedCode, "AI Agent modified sketch");
      actions.push({
        id: editActionId,
        type: "edit_code",
        status: "success",
        label: `Updated ${opts.effectiveActiveFileName}`,
        previousCode,
        appliedCode,
      });
    }
  }
  if (res.autoSwitchedFrom) await deps.refreshConfig();

  const hasAppliedAny = isMultiFileReply || Boolean(appliedCode);
  const fallbackReply = hasAppliedAny
    ? "Updated sketch ready in your editor."
    : hasCompile
      ? "Verifying firmware compilation..."
      : hasFlash
        ? "Uploading firmware to board..."
        : replyRaw;
  const flashMsgId = String(Date.now() + 1);
  deps.setChatMessages((prev) => [
    ...prev,
    {
      id: flashMsgId,
      role: "flash",
      text: cleanReply || fallbackReply,
      ...(replyReasoning ? { reasoningText: replyReasoning } : {}),
      actions: actions.length > 0 ? actions : undefined,
      autoSwitchedFrom: res.autoSwitchedFrom,
      providerName: res.providerName,
      model: res.model,
      isQuotaExceeded: res.isQuotaExceeded,
    },
  ]);
  setTimeout(() => deps.scrollToBottom("smooth", true), 40);
  setTimeout(() => deps.scrollToBottom("smooth", true), 120);

  if (opts.controller.signal.aborted) return;

  if (deferredToReview) {
    deps.openCodeDiffReview(
      flashMsgId,
      editActionId,
      previousCode,
      appliedCode,
      cleanReply || "AI Agent proposed code modifications",
      {
        userGoal: effectiveUserGoal,
        attachmentContext: opts.attachmentContext,
        shouldFlash: hasFlash,
      }
    );
  } else if (hasAppliedAny || hasCompile) {
    await deps.runVerifyAndHealLoop({
      msgId: flashMsgId,
      editActionId: hasAppliedAny ? editActionId : undefined,
      initialCode: activeUpdatedCode || appliedCode || deps.currentCode() || "",
      userGoal: effectiveUserGoal,
      attachmentContext: opts.attachmentContext,
      shouldFlash: hasFlash,
      requestedBoardFqbn: targetBoardFqbn,
      signal: opts.controller.signal,
    });
  } else if (targetBoardFqbn && deps.onSwitchBoard) {
    const switched = deps.onSwitchBoard(targetBoardFqbn);
    if (switched) {
      deps.setChatMessages((prev) =>
        prev.map((m) =>
          m.id === flashMsgId
            ? {
                ...m,
                actions: [
                  ...(m.actions || []),
                  {
                    id: `act-board-${Date.now()}`,
                    type: "compile" as const,
                    status: "success" as const,
                    label: `Switched board to ${switched.name}`,
                  },
                ],
              }
            : m
        )
      );
    }
  } else if (hasFlash) {
    await deps.runUploadAction(flashMsgId, deps.currentCode() || "", opts.controller.signal);
  }
}
