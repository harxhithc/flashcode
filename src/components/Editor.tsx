import { Component, onMount, onCleanup, createEffect } from "solid-js";
import * as monaco from "../services/monacoCore";
import { lspClient, registerMonacoLspProviders } from "../services/lspClient";
import { pathToFileUri } from "../services/lspProtocol";
import { getMonacoThemeName, useTheme } from "../services/theme";
import { ensureFlashcodeMonacoThemes } from "../services/monacoTheme";
import { gitFileDiff } from "../services/git";
import { markPerf } from "../services/perfTrace.ts";

interface EditorProps {
  code: string;
  fileId?: string;
  filePath?: string;
  sketchDir?: string;
  isGitRepo?: boolean;
  gitRevision?: number;
  jumpToLine?: { line: number; nonce: number } | null;
  onChange: (value: string) => void;
  onSave?: () => void;
  onEditorReady?: (getValue: () => string) => void;
}

export const Editor: Component<EditorProps> = (props) => {
  let editorContainer!: HTMLDivElement;
  let editorInstance: monaco.editor.IStandaloneCodeEditor | null = null;
  let lspDispose: (() => void) | null = null;
  let lspSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let gitDiffTimer: ReturnType<typeof setTimeout> | null = null;
  let gitDecorationIds: string[] = [];
  let isInternalChange = false;
  let lastFileId = "";
  let gitGutterSeq = 0;
  const { resolvedTheme } = useTheme();

  const clearGitGutter = () => {
    if (gitDiffTimer) {
      clearTimeout(gitDiffTimer);
      gitDiffTimer = null;
    }
    gitGutterSeq += 1;
    if (editorInstance) {
      gitDecorationIds = editorInstance.deltaDecorations(gitDecorationIds, []);
    }
  };

  const applyGitGutterDecorations = async () => {
    if (!editorInstance) return;
    const dir = props.sketchDir?.trim() || "";
    const filePath = props.filePath?.trim() || "";
    if (!props.isGitRepo || !dir || !filePath) {
      clearGitGutter();
      return;
    }
    const reqSeq = ++gitGutterSeq;
    const diff = await gitFileDiff(dir, filePath, false);
    if (
      !editorInstance ||
      !props.isGitRepo ||
      reqSeq !== gitGutterSeq ||
      (props.sketchDir?.trim() || "") !== dir ||
      (props.filePath?.trim() || "") !== filePath
    ) {
      return;
    }
    if (!diff || diff.hunks.length === 0) {
      gitDecorationIds = editorInstance.deltaDecorations(gitDecorationIds, []);
      return;
    }
    const decorations: monaco.editor.IModelDeltaDecoration[] = diff.hunks.map((h) => {
      const className =
        h.kind === "added"
          ? "git-gutter-added"
          : h.kind === "deleted"
            ? "git-gutter-deleted"
            : "git-gutter-modified";
      return {
        range: new monaco.Range(h.startLine, 1, h.endLine, 1),
        options: {
          isWholeLine: false,
          linesDecorationsClassName: className,
        },
      };
    });
    gitDecorationIds = editorInstance.deltaDecorations(gitDecorationIds, decorations);
  };

  const scheduleGitGutterRefresh = (immediate = false) => {
    if (gitDiffTimer) {
      clearTimeout(gitDiffTimer);
      gitDiffTimer = null;
    }
    if (!props.isGitRepo) {
      return;
    }
    if (immediate) {
      void applyGitGutterDecorations();
    } else {
      gitDiffTimer = setTimeout(() => {
        gitDiffTimer = null;
        void applyGitGutterDecorations();
      }, 600);
    }
  };

  const scheduleLspSync = (filePath: string | undefined, text: string, immediate = false) => {
    if (!filePath) return;
    const uri = pathToFileUri(filePath);
    if (lspSyncTimer) {
      clearTimeout(lspSyncTimer);
      lspSyncTimer = null;
    }
    if (immediate) {
      void lspClient.syncDocument(uri, text);
    } else {
      lspSyncTimer = setTimeout(() => {
        lspSyncTimer = null;
        void lspClient.syncDocument(uri, text);
      }, 250);
    }
  };

  // Reactively sync editor when fileId or code changes
  createEffect(() => {
    const currentCode = props.code;
    const currentFileId = props.fileId || "";

    if (!editorInstance) return;

    if (lastFileId !== currentFileId) {
      lastFileId = currentFileId;
      isInternalChange = true;
      editorInstance.setValue(currentCode);
      editorInstance.setPosition({ lineNumber: 1, column: 1 });
      editorInstance.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
      isInternalChange = false;
      scheduleLspSync(props.filePath, currentCode, true);
      scheduleGitGutterRefresh(true);
      return;
    }

    const currentVal = editorInstance.getValue();
    if (currentVal !== currentCode) {
      isInternalChange = true;
      const model = editorInstance.getModel();
      const position = editorInstance.getPosition();
      if (model) {
        editorInstance.pushUndoStop();
        editorInstance.executeEdits("flash-agent", [
          {
            range: model.getFullModelRange(),
            text: currentCode,
            forceMoveMarkers: true,
          },
        ]);
        editorInstance.pushUndoStop();
      } else {
        editorInstance.setValue(currentCode);
      }
      if (position) {
        editorInstance.setPosition(position);
      }
      isInternalChange = false;
      scheduleGitGutterRefresh(true);
    }
  });

  createEffect(() => {
    const _rev = props.gitRevision;
    const _dir = props.sketchDir;
    const _path = props.filePath;
    const isRepo = props.isGitRepo;
    if (!editorInstance) return;
    if (!isRepo || !_dir?.trim() || !_path?.trim()) {
      clearGitGutter();
      return;
    }
    if (_rev === undefined) return;
    scheduleGitGutterRefresh(true);
  });

  createEffect(() => {
    const themeName = getMonacoThemeName(resolvedTheme());
    if (editorInstance) {
      monaco.editor.setTheme(themeName);
    }
  });

  onMount(() => {
    ensureFlashcodeMonacoThemes(monaco);
    const reduceMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Create Monaco Instance
    lastFileId = props.fileId || "";
    editorInstance = monaco.editor.create(editorContainer, {
      value: props.code,
      language: "cpp",
      theme: getMonacoThemeName(resolvedTheme()),
      fontSize: 14,
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Mono', 'Cascadia Code', Consolas, 'DejaVu Sans Mono', monospace",
      fontLigatures: true,
      lineNumbers: "on",
      minimap: {
        enabled: false,
      },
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
      scrollBeyondLastLine: false,
      automaticLayout: true,
      tabSize: 2,
      renderLineHighlight: "all",
      cursorBlinking: reduceMotion ? "solid" : "blink",
      cursorSmoothCaretAnimation: reduceMotion ? "off" : "on",
      smoothScrolling: !reduceMotion,
      padding: { top: 12, bottom: 12 },
    });

    // Expose live getValue to parent
    if (props.onEditorReady) {
      props.onEditorReady(() => editorInstance?.getValue() ?? props.code);
    }

    // Track text changes
    editorInstance.onDidChangeModelContent(() => {
      if (editorInstance && !isInternalChange) {
        const val = editorInstance.getValue();
        props.onChange(val);
        scheduleLspSync(props.filePath, val, false);
        scheduleGitGutterRefresh(false);
      }
    });

    // Keyboard shortcut: Ctrl+S to save
    editorInstance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      if (props.onSave) {
        props.onSave();
      }
      setTimeout(() => scheduleGitGutterRefresh(true), 120);
    });

    // Register Native AI Copilot Ghost Text Provider
    // Register clangd LSP providers (diagnostics, completion, hover, definition)
    lspDispose = registerMonacoLspProviders(monaco, editorInstance, () =>
      props.filePath ? pathToFileUri(props.filePath) : null
    );
    scheduleLspSync(props.filePath, props.code, true);
    scheduleGitGutterRefresh(true);
    markPerf("ui.editor_mounted");
  });

  createEffect(() => {
    const target = props.jumpToLine;
    if (!target || !editorInstance) return;
    const line = Math.max(1, target.line);
    requestAnimationFrame(() => {
      if (!editorInstance) return;
      editorInstance.revealLineInCenter(line);
      editorInstance.setPosition({ lineNumber: line, column: 1 });
      editorInstance.focus();
    });
  });

  onCleanup(() => {
    if (gitDiffTimer) {
      clearTimeout(gitDiffTimer);
    }
    if (lspSyncTimer) {
      clearTimeout(lspSyncTimer);
    }
    if (lspDispose) {
      lspDispose();
    }
    if (editorInstance) {
      editorInstance.dispose();
    }
  });

  return (
    <div class="relative w-full h-full overflow-hidden">
      <div ref={editorContainer} class="w-full h-full" />
    </div>
  );
};

export default Editor;
