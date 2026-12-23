import type * as MonacoApi from "monaco-editor/esm/vs/editor/editor.api";

let themesRegistered = false;

export function ensureFlashcodeMonacoThemes(monacoNs: typeof MonacoApi): void {
  if (themesRegistered) return;
  themesRegistered = true;

  monacoNs.editor.defineTheme("flashcode-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6B7280", fontStyle: "italic" },
      { token: "keyword", foreground: "00F0FF", fontStyle: "bold" },
      { token: "type", foreground: "60A5FA" },
      { token: "string", foreground: "34D399" },
      { token: "number", foreground: "FBBF24" },
      { token: "function", foreground: "A78BFA" },
    ],
    colors: {
      "editor.background": "#0F0F11",
      "editor.foreground": "#F4F4F5",
      "editor.lineHighlightBackground": "#18181B",
      "editorLineNumber.foreground": "#52525B",
      "editorLineNumber.activeForeground": "#00F0FF",
      "editorCursor.foreground": "#00F0FF",
      "editor.selectionBackground": "#27272A",
      "editor.inactiveSelectionBackground": "#1E1E22",
      "editorOverviewRuler.border": "#00000000",
      "editorOverviewRuler.background": "#0F0F11",
      "editorOverviewRuler.currentContentForeground": "#00000000",
      "editorOverviewRuler.selectionHighlightForeground": "#00000000",
      "editorOverviewRuler.wordHighlightForeground": "#00000000",
      "editorOverviewRuler.findMatchForeground": "#00000000",
      "scrollbar.shadow": "#00000000",
      "scrollbarSlider.background": "#27272A60",
      "scrollbarSlider.hoverBackground": "#3F3F4680",
      "scrollbarSlider.activeBackground": "#52525B",
      "diffEditor.insertedLineBackground": "#10B9811A",
      "diffEditor.insertedTextBackground": "#10B98130",
      "diffEditor.removedLineBackground": "#EF44441A",
      "diffEditor.removedTextBackground": "#EF444430",
      "diffEditorGutter.insertedLineBackground": "#10B98126",
      "diffEditorGutter.removedLineBackground": "#EF444426",
      "diffEditor.diagonalFill": "#27272A40",
    },
  });

  monacoNs.editor.defineTheme("flashcode-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "64748B", fontStyle: "italic" },
      { token: "keyword", foreground: "0284C7", fontStyle: "bold" },
      { token: "type", foreground: "2563EB" },
      { token: "string", foreground: "059669" },
      { token: "number", foreground: "D97706" },
      { token: "function", foreground: "7C3AED" },
    ],
    colors: {
      "editor.background": "#F8FAFC",
      "editor.foreground": "#0F172A",
      "editor.lineHighlightBackground": "#F1F5F9",
      "editorLineNumber.foreground": "#94A3B8",
      "editorLineNumber.activeForeground": "#0284C7",
      "editorCursor.foreground": "#0284C7",
      "editor.selectionBackground": "#BAE6FD",
      "editor.inactiveSelectionBackground": "#E2E8F0",
      "editorOverviewRuler.border": "#00000000",
      "editorOverviewRuler.background": "#F8FAFC",
      "scrollbar.shadow": "#00000000",
      "scrollbarSlider.background": "#CBD5E180",
      "scrollbarSlider.hoverBackground": "#94A3B899",
      "scrollbarSlider.activeBackground": "#64748B",
      "diffEditor.insertedLineBackground": "#10B98122",
      "diffEditor.insertedTextBackground": "#10B98138",
      "diffEditor.removedLineBackground": "#EF44441F",
      "diffEditor.removedTextBackground": "#EF444436",
      "diffEditorGutter.insertedLineBackground": "#10B98130",
      "diffEditorGutter.removedLineBackground": "#EF44442E",
      "diffEditor.diagonalFill": "#CBD5E140",
    },
  });
}
