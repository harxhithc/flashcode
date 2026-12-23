import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import * as monaco from "../services/monacoCore";
import { Check, CheckCheck, FileDiff, X } from "lucide-solid";
import {
  type HunkDecision,
  applySelectedHunks,
  computeLineHunks,
} from "./diffHunkHelper";
import { getMonacoThemeName, useTheme } from "../services/theme";
import { ModalShell } from "./ui/ModalShell";
import { ensureFlashcodeMonacoThemes } from "../services/monacoTheme";

export interface AgentDiffModalProps {
  isOpen: boolean;
  fileName: string;
  originalCode: string;
  proposedCode: string;
  reason?: string;
  onAccept: (mergedCode: string) => void;
  onReject: () => void;
}

export const AgentDiffModal: Component<AgentDiffModalProps> = (props) => {
  let diffContainer!: HTMLDivElement;
  let diffEditor: monaco.editor.IStandaloneDiffEditor | null = null;
  let originalModel: monaco.editor.ITextModel | null = null;
  let modifiedModel: monaco.editor.ITextModel | null = null;
  const { resolvedTheme } = useTheme();

  const hunks = createMemo(() => computeLineHunks(props.originalCode, props.proposedCode));
  const [decisions, setDecisions] = createSignal<Record<number, HunkDecision>>({});

  createEffect(() => {
    // Initialize all hunks as accepted-by-default for live preview, allowing per-hunk rejection/toggle
    const list = hunks();
    const init: Record<number, HunkDecision> = {};
    for (const h of list) {
      init[h.id] = "accepted";
    }
    setDecisions(init);
  });

  const mergedPreview = createMemo(() =>
    applySelectedHunks(props.originalCode, hunks(), decisions())
  );

  const acceptedCount = createMemo(
    () => hunks().filter((h) => (decisions()[h.id] ?? "accepted") === "accepted").length
  );

  const toggleHunk = (id: number, decision: HunkDecision) => {
    setDecisions((prev) => ({ ...prev, [id]: decision }));
  };

  onMount(() => {
    ensureFlashcodeMonacoThemes(monaco);
    originalModel = monaco.editor.createModel(props.originalCode, "cpp");
    modifiedModel = monaco.editor.createModel(mergedPreview(), "cpp");
    diffEditor = monaco.editor.createDiffEditor(diffContainer, {
      theme: getMonacoThemeName(resolvedTheme()),
      automaticLayout: true,
      readOnly: true,
      renderSideBySide: true,
      enableSplitViewResizing: true,
      minimap: { enabled: false },
      overviewRulerBorder: false,
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: {
        vertical: "auto",
        verticalScrollbarSize: 6,
        horizontal: "auto",
        horizontalScrollbarSize: 6,
        useShadows: false,
        verticalHasArrows: false,
        horizontalHasArrows: false,
      },
      fontSize: 12,
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Mono', Consolas, 'DejaVu Sans Mono', monospace",
      scrollBeyondLastLine: false,
    });
    diffEditor.setModel({ original: originalModel, modified: modifiedModel });

    onCleanup(() => {
      diffEditor?.dispose();
      originalModel?.dispose();
      modifiedModel?.dispose();
      diffEditor = null;
      originalModel = null;
      modifiedModel = null;
    });
  });

  createEffect(() => {
    const themeName = getMonacoThemeName(resolvedTheme());
    if (diffEditor) {
      monaco.editor.setTheme(themeName);
    }
  });

  createEffect(() => {
    if (!props.isOpen) return;
    if (originalModel && originalModel.getValue() !== props.originalCode) {
      originalModel.setValue(props.originalCode);
    }
    const nextMerged = mergedPreview();
    if (modifiedModel && modifiedModel.getValue() !== nextMerged) {
      modifiedModel.setValue(nextMerged);
    }
  });

  return (
    <ModalShell
      isOpen={props.isOpen}
      onClose={props.onReject}
      titleId="agent-diff-modal-title"
      size="2xl"
      class="max-w-6xl h-[82vh]"
    >
      <div class="flex flex-col h-full overflow-hidden bg-bg-surface">
          {/* Header */}
          <div class="px-4 py-3 border-b border-border-subtle bg-bg-canvas flex items-center justify-between gap-3">
            <div class="flex items-center gap-2.5 min-w-0">
              <FileDiff size={16} class="text-accent-text shrink-0" aria-hidden="true" />
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h2 id="agent-diff-modal-title" class="text-xs font-sans font-semibold text-text-primary truncate">
                    Review Proposed Changes — {props.fileName}
                  </h2>
                  <span class="text-[10px] font-mono text-text-muted">
                    {hunks().length} {hunks().length === 1 ? "hunk" : "hunks"}
                  </span>
                </div>
                <Show when={props.reason}>
                  <p class="text-[11px] font-sans text-text-muted truncate mt-0.5">
                    {props.reason}
                  </p>
                </Show>
              </div>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={props.onReject}
                class="px-3 py-1.5 rounded-lg bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-xs font-sans text-text-primary flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <X size={13} />
                <span>Reject</span>
              </button>

              <Show when={acceptedCount() > 0 && acceptedCount() < hunks().length}>
                <button
                  type="button"
                  onClick={() => props.onAccept(mergedPreview())}
                  class="px-3 py-1.5 rounded-lg bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-xs font-sans font-medium text-text-primary flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Check size={13} />
                  <span>
                    Apply Selected ({acceptedCount()}/{hunks().length})
                  </span>
                </button>
              </Show>

              <button
                type="button"
                onClick={() => props.onAccept(props.proposedCode)}
                class="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-xs font-sans font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <CheckCheck size={13} />
                <span>Accept All</span>
              </button>
            </div>
          </div>

          {/* Per-Hunk Selection Bar */}
          <Show when={hunks().length > 0}>
            <div class="px-4 py-2 border-b border-border-subtle bg-bg-canvas flex items-center gap-2 overflow-x-auto">
              <span class="text-[10px] font-sans text-text-muted shrink-0">
                Hunks:
              </span>
              <For each={hunks()}>
                {(hunk) => {
                  const decision = () => decisions()[hunk.id] ?? "accepted";
                  return (
                    <div
                      class={`flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-mono shrink-0 transition-colors hover:bg-bg-hover ${
                        decision() === "accepted" ? "text-text-primary" : "text-text-muted"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          diffEditor?.revealLineInCenter(hunk.originalStartLine + 1)
                        }
                        class="hover:underline cursor-pointer"
                        title="Jump to hunk in diff"
                      >
                        #{hunk.id + 1} L{hunk.originalStartLine + 1} (-
                        {hunk.removedLines.length}/+{hunk.addedLines.length})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          toggleHunk(
                            hunk.id,
                            decision() === "accepted" ? "rejected" : "accepted"
                          )
                        }
                        class="p-0.5 rounded hover:bg-bg-hover cursor-pointer"
                        title={
                          decision() === "accepted" ? "Reject this hunk" : "Accept this hunk"
                        }
                      >
                        {decision() === "accepted" ? <Check size={11} /> : <X size={11} />}
                      </button>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>

          {/* Monaco Side-by-Side Diff View */}
          <div class="flex-1 min-h-0 bg-bg-canvas">
            <div ref={diffContainer} class="w-full h-full" />
          </div>
        </div>
    </ModalShell>
  );
};
