import {
  getModelCapabilityProfile,
  type AIConfigResponse,
} from "../../../services/ai";
import { isConversationalTurn } from "../../../services/agent/turnHeuristics";
import { isMultiFileCreationGoal } from "../../../services/agentSubagents";
import type { AiChatImage, AutonomyMode, ProcessedAttachment } from "../../../services/attachments/limits";
import { getErrorMessage } from "../../../services/utils";
import {
  finalizeStreamingErrorMessages,
  stopStreamingFlags,
} from "../../../services/ui/copilotStreamReducer";
import {
  buildPreflightRepairPayload,
  enrichUserGoalWithPreflightRepair,
} from "../agentVerifyHelper";
import type { ChatMessage } from "../types";
import { executeAutonomousTurnImpl, type RunAutonomousTurnDeps } from "./autonomousTurnRunner";
import { executeDirectChatTurnImpl, type RunDirectChatTurnDeps } from "./directChatTurnRunner";

export interface SendMessageOptions {
  rawErrorLogs?: string | undefined;
  backgroundContext?: string | undefined;
}

export interface SendMessageOrchestratorDeps {
  config: () => AIConfigResponse | null;
  activeProvider: () => AIConfigResponse["providers"][string] | null;
  resolvedLocalModel: () => string | null;
  isSmallModelMode: () => boolean;
  canUseAutoHeal: () => boolean;
  autonomyMode: () => AutonomyMode;
  isThinking: () => boolean;
  setIsThinking: (val: boolean) => void;
  inputMessage: () => string;
  setInputMessage: (val: string) => void;
  chatMessages: () => ChatMessage[];
  setChatMessages: (updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
  maybeDeriveTitle: (prompt: string) => void;
  consumeStagedForSend: (text: string) => Promise<{
    sentMeta: { id: string; fileName: string; kind: "pdf" | "docx" | "text" | "image"; summary: string }[];
    attachmentContext: string;
    images: AiChatImage[];
  }>;
  sessionDocs: () => ProcessedAttachment[];
  scrollToBottom: (behavior?: ScrollBehavior, force?: boolean) => void;
  setUserScrolledUp: (val: boolean) => void;
  sketchDir: () => string | undefined;
  activeFileName: () => string | undefined;
  sketchFiles: () => { name: string; content: string }[] | undefined;
  selectedBoard: () => { name?: string; fqbn?: string } | null | undefined;
  getEnsureSketchDir: () =>
    | (() => Promise<{ sketchDir: string; activeFileName: string } | null>)
    | undefined;
  setAbortController: (controller: AbortController | null) => void;
  getAbortController: () => AbortController | null;
  autonomousDeps: RunAutonomousTurnDeps;
  directDeps: RunDirectChatTurnDeps;
}

function resolveActiveModelCapability(deps: SendMessageOrchestratorDeps) {
  const actProvId = deps.config()?.activeProviderId || "";
  const actProv = deps.activeProvider();
  const actModel =
    (actProvId === "lmstudio" && deps.resolvedLocalModel()) ||
    actProv?.selectedModel ||
    "";
  if (!actProvId || !actModel) return undefined;
  return getModelCapabilityProfile(actProvId, actModel, actProv?.baseUrl || "");
}

export async function runSendMessageOrchestrator(
  deps: SendMessageOrchestratorDeps,
  customPrompt?: string,
  opts?: SendMessageOptions
): Promise<void> {
  const text = (customPrompt || deps.inputMessage()).trim();
  if (!text || deps.isThinking()) return;
  const previousTurns = deps
    .chatMessages()
    .filter((m) => m.id !== "intro" && !m.isQuotaExceeded && m.text.trim().length > 0)
    .slice(-4)
    .map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.text.length > 350 ? `${m.text.slice(0, 350)}...` : m.text,
    }));
  deps.maybeDeriveTitle(text);
  const attachmentPayload = await deps.consumeStagedForSend(text);
  deps.setChatMessages((prev) => [
    ...prev,
    {
      id: String(Date.now()),
      role: "user",
      text,
      attachments: attachmentPayload.sentMeta.length > 0 ? attachmentPayload.sentMeta : undefined,
      timestamp: Date.now(),
    },
  ]);
  deps.setInputMessage("");
  deps.setIsThinking(true);
  deps.setUserScrolledUp(false);
  deps.scrollToBottom("smooth", true);
  setTimeout(() => deps.scrollToBottom("smooth", true), 30);
  setTimeout(() => deps.scrollToBottom("smooth", true), 100);
  const controller = new AbortController();
  deps.setAbortController(controller);
  try {
    let effectiveSketchDir = deps.sketchDir()?.trim() || "";
    let effectiveActiveFileName = deps.activeFileName() || "sketch.ino";
    const ensureSketchDir = deps.getEnsureSketchDir();
    if (
      deps.canUseAutoHeal() &&
      !effectiveSketchDir &&
      ensureSketchDir &&
      (isMultiFileCreationGoal(text) || (deps.sketchFiles()?.length ?? 0) > 1)
    ) {
      const ensured = await ensureSketchDir();
      if (ensured?.sketchDir) {
        effectiveSketchDir = ensured.sketchDir;
        effectiveActiveFileName = ensured.activeFileName || effectiveActiveFileName;
      }
    }
    if (deps.canUseAutoHeal() && Boolean(effectiveSketchDir)) {
      const flashMsgId = String(Date.now() + 1);
      const currentActProv = deps.activeProvider();
      const currentActModel =
        currentActProv?.id === "lmstudio" && deps.resolvedLocalModel()
          ? deps.resolvedLocalModel()!
          : currentActProv?.selectedModel;
      deps.setChatMessages((prev) => [
        ...prev,
        {
          id: flashMsgId,
          role: "flash",
          text: "",
          steps: [],
          isStreaming: true,
          ...(currentActProv?.name ? { providerName: currentActProv.name } : {}),
          ...(currentActModel ? { model: currentActModel } : {}),
          timestamp: Date.now(),
        },
      ]);
      setTimeout(() => deps.scrollToBottom("smooth", true), 40);
      const hasTurnAttachments =
        Boolean(attachmentPayload.attachmentContext?.trim()) ||
        attachmentPayload.images.length > 0 ||
        deps.sessionDocs().length > 0;
      const isSimpleGreeting =
        !opts?.backgroundContext &&
        !opts?.rawErrorLogs &&
        isConversationalTurn(text, {
          hasAttachments: hasTurnAttachments,
          hasImages: attachmentPayload.images.length > 0,
        });
      const capability = resolveActiveModelCapability(deps);
      let enrichedGoal = text;
      if (opts?.backgroundContext?.trim()) {
        enrichedGoal = `${text}\n\n${opts.backgroundContext.trim()}`;
      } else if (opts?.rawErrorLogs?.trim()) {
        const board = deps.selectedBoard();
        const payload = await buildPreflightRepairPayload({
          rawLogs: opts.rawErrorLogs,
          boardLabel: board ? `${board.name} (${board.fqbn})` : undefined,
          sketchDir: effectiveSketchDir,
          fqbn: board?.fqbn ?? null,
          smallModelMode: deps.isSmallModelMode(),
          capability,
          signal: controller.signal,
        });
        if (payload.backgroundContext) {
          enrichedGoal = `${text}\n\n${payload.backgroundContext}`;
        }
      } else if (!isSimpleGreeting) {
        enrichedGoal = await enrichUserGoalWithPreflightRepair({
          userText: text,
          sketchDir: effectiveSketchDir,
          fqbn: deps.selectedBoard()?.fqbn ?? null,
          smallModelMode: deps.isSmallModelMode(),
          capability,
          signal: controller.signal,
        });
      }
      if (controller.signal.aborted) return;
      await executeAutonomousTurnImpl(deps.autonomousDeps, {
        flashMsgId,
        userGoal: enrichedGoal,
        mode: deps.autonomyMode(),
        controller,
        sketchDirOverride: effectiveSketchDir,
        activeFileNameOverride: effectiveActiveFileName,
        attachmentContext: attachmentPayload.attachmentContext,
        images: attachmentPayload.images,
      });
      return;
    }
    const directText = opts?.backgroundContext?.trim()
      ? `${text}\n\n${opts.backgroundContext.trim()}`
      : opts?.rawErrorLogs?.trim()
        ? `${text}\n\n\`\`\`text\n${opts.rawErrorLogs.trim().slice(0, 3_000)}\n\`\`\``
        : text;
    await executeDirectChatTurnImpl(deps.directDeps, {
      text: directText,
      effectiveActiveFileName,
      previousTurns,
      attachmentContext: attachmentPayload.attachmentContext,
      images: attachmentPayload.images,
      controller,
    });
  } catch (err: unknown) {
    deps.setChatMessages((prev) =>
      finalizeStreamingErrorMessages(prev, {
        id: String(Date.now() + 1),
        role: "flash",
        text: `Flash encountered an error: ${getErrorMessage(err)}`,
      })
    );
    setTimeout(() => deps.scrollToBottom("smooth", true), 40);
  } finally {
    if (deps.getAbortController() === controller) deps.setAbortController(null);
    deps.setChatMessages(stopStreamingFlags);
    deps.setIsThinking(false);
  }
}

export async function runAutoFixErrorOrchestrator(
  deps: SendMessageOrchestratorDeps,
  errorText: string
): Promise<void> {
  const sketchDir = deps.sketchDir()?.trim();
  if (!sketchDir || deps.isThinking()) {
    void runSendMessageOrchestrator(deps, errorText);
    return;
  }
  const board = deps.selectedBoard();
  const payload = await buildPreflightRepairPayload({
    rawLogs: errorText,
    boardLabel: board ? `${board.name} (${board.fqbn})` : undefined,
    sketchDir,
    fqbn: board?.fqbn ?? null,
    smallModelMode: deps.isSmallModelMode(),
    capability: resolveActiveModelCapability(deps),
  });
  void runSendMessageOrchestrator(
    deps,
    payload.displayText,
    payload.backgroundContext ? { backgroundContext: payload.backgroundContext } : undefined
  );
}
