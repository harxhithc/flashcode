import { Component, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { ChevronDown, ChevronUp, FileCode2, X } from "lucide-solid";
import * as monaco from "../services/monacoCore";
import type { GitFileDiff } from "../services/git";
import { getMonacoThemeName, useTheme } from "../services/theme";
import { ensureFlashcodeMonacoThemes } from "../services/monacoTheme";
import { computeLineHunks } from "./diffHunkHelper";

export interface InlineGitDiffViewProps {
  diff: GitFileDiff;
  onClose: () => void;
  onOpenFile?: () => void;
}

function resolveMonacoLanguage(filePath: string): string {
  const lower = filePath.trim().toLowerCase();
  if (lower.endsWith(".c") || lower.endsWith(".h")) return "c";
  if (
    lower.endsWith(".ino") ||
    lower.endsWith(".pde") ||
    lower.endsWith(".cpp") ||
    lower.endsWith(".cc") ||
    lower.endsWith(".cxx") ||
    lower.endsWith(".hpp") ||
    lower.endsWith(".hh") ||
    lower.endsWith(".hxx")
  ) {
    return "cpp";
  }
  return "plaintext";
}

export const InlineGitDiffView: Component<InlineGitDiffViewProps> = (props) => {
  let diffContainer!: HTMLDivElement;
  let diffEditor: monaco.editor.IStandaloneDiffEditor | null = null;
  let originalModel: monaco.editor.ITextModel | null = null;
  let modifiedModel: monaco.editor.ITextModel | null = null;
  const { resolvedTheme } = useTheme();
  const [activeChangeIdx, setActiveChangeIdx] = createSignal(0);

  const lineHunks = createMemo(() =>
    computeLineHunks(props.diff.originalContent, props.diff.currentContent)
  );

  const diffStats = createMemo(() => {
    let added = 0;
    let removed = 0;
    for (const h of lineHunks()) {
      added += h.addedLines.length;
      removed += h.removedLines.length;
    }
    return { added, removed };
  });

  const changeLines = createMemo(() => {
    if (props.diff.hunks.length > 0) {
      return props.diff.hunks.map((h) => Math.max(1, h.startLine));
    }
    return lineHunks().map((h) => Math.max(1, h.originalStartLine + 1));
  });

  const revealChangeAt = (idx: number) => {
    const lines = changeLines();
    if (!diffEditor || lines.length === 0) return;
    const bounded = ((idx % lines.length) + lines.length) % lines.length;
    setActiveChangeIdx(bounded);
    const targetLine = lines[bounded] ?? 1;
    diffEditor.getModifiedEditor().revealLineInCenter(targetLine);
  };

  onMount(() => {
    ensureFlashcodeMonacoThemes(monaco);
    const lang = resolveMonacoLanguage(props.diff.filePath);
    originalModel = monaco.editor.createModel(props.diff.originalContent, lang);
    modifiedModel = monaco.editor.createModel(props.diff.currentContent, lang);
    diffEditor = monaco.editor.createDiffEditor(diffContainer, {
      theme: getMonacoThemeName(resolvedTheme()),
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: false,
      useInlineViewWhenSpaceIsLimited: true,
      renderMarginRevertIcon: false,
      renderGutterMenu: false,
      renderIndicators: true,
      renderOverviewRuler: false,
      diffAlgorithm: "advanced",
      experimental: {
        useTrueInlineView: true,
      },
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
      fontSize: 13.5,
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Mono', 'Cascadia Code', Consolas, 'DejaVu Sans Mono', monospace",
      fontLigatures: true,
      scrollBeyondLastLine: false,
      padding: { top: 10, bottom: 10 },
    });
    diffEditor.setModel({ original: originalModel, modified: modifiedModel });

    const firstLine = changeLines()[0];
    if (firstLine) {
      requestAnimationFrame(() => {
        diffEditor?.getModifiedEditor().revealLineInCenter(firstLine);
      });
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    onCleanup(() => {
      window.removeEventListener("keydown", handleKeyDown);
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
    const nextOrig = props.diff.originalContent;
    const nextCurr = props.diff.currentContent;
    const nextLang = resolveMonacoLanguage(props.diff.filePath);
    if (originalModel) {
      if (originalModel.getLanguageId() !== nextLang) {
        monaco.editor.setModelLanguage(originalModel, nextLang);
      }
      if (originalModel.getValue() !== nextOrig) {
        originalModel.setValue(nextOrig);
      }
    }
    if (modifiedModel) {
      if (modifiedModel.getLanguageId() !== nextLang) {
        monaco.editor.setModelLanguage(modifiedModel, nextLang);
      }
      if (modifiedModel.getValue() !== nextCurr) {
        modifiedModel.setValue(nextCurr);
      }
    }
    const firstLine = changeLines()[0];
    if (firstLine) {
      setActiveChangeIdx(0);
      requestAnimationFrame(() => {
        diffEditor?.getModifiedEditor().revealLineInCenter(firstLine);
      });
    }
  });

  return (
    <div class="flex flex-col w-full h-full min-h-0 bg-bg-canvas">
      {/* Slim VS Code / Antigravity-style inline diff header */}
      <div class="h-8 shrink-0 px-3 border-b border-border-subtle bg-bg-surface flex items-center justify-between gap-3 text-xs select-none">
        <div class="flex items-center gap-2 min-w-0">
          <span class="font-mono text-[11.5px] text-text-primary truncate">
            {props.diff.filePath}
          </span>
          <span class="text-[10px] px-1.5 py-0.5 rounded bg-bg-elevated border border-border-subtle text-text-muted shrink-0">
            {props.diff.staged ? "Staged" : "Working Tree"}
          </span>
          <Show when={diffStats().removed > 0 || diffStats().added > 0}>
            <span class="flex items-center gap-1 font-mono text-[10.5px] shrink-0">
              <Show when={diffStats().removed > 0}>
                <span class="text-danger-text">-{diffStats().removed}</span>
              </Show>
              <Show when={diffStats().added > 0}>
                <span class="text-success-text">+{diffStats().added}</span>
              </Show>
            </span>
          </Show>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <Show when={changeLines().length > 0}>
            <span class="text-[10px] font-mono text-text-muted mr-1">
              {activeChangeIdx() + 1}/{changeLines().length}
            </span>
            <button
              type="button"
              onClick={() => revealChangeAt(activeChangeIdx() - 1)}
              class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
              title="Previous change"
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              onClick={() => revealChangeAt(activeChangeIdx() + 1)}
              class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
              title="Next change"
            >
              <ChevronDown size={13} />
            </button>
          </Show>

          <Show when={props.onOpenFile}>
            <button
              type="button"
              onClick={() => props.onOpenFile?.()}
              class="ml-1 px-2 py-0.5 rounded bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-[11px] text-text-secondary hover:text-text-primary flex items-center gap-1 transition-colors cursor-pointer"
              title="Open file in editor"
            >
              <FileCode2 size={12} />
              <span>Edit File</span>
            </button>
          </Show>

          <button
            type="button"
            onClick={props.onClose}
            class="ml-1 p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
            title="Close diff (Esc)"
            aria-label="Close diff"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Inline Unified Diff Canvas */}
      <div class="flex-1 min-h-0 relative overflow-hidden">
        <Show
          when={
            props.diff.originalContent !== props.diff.currentContent ||
            props.diff.hunks.length > 0
          }
          fallback={
            <div class="w-full h-full flex items-center justify-center text-xs text-text-muted">
              No changes between HEAD and {props.diff.staged ? "staged index" : "working tree"}.
            </div>
          }
        >
          <div ref={diffContainer} class="w-full h-full" />
        </Show>
      </div>
    </div>
  );
};

export default InlineGitDiffView;
