import { Component, Show, Suspense, lazy } from "solid-js";
import { EditorTabBar } from "../EditorTabBar";
import { EmptyState } from "../EmptyState";
import type { OpenFileItem } from "../TopBar";
import type { RecentFileItem } from "../FileExplorerDrawer";
import type { ActiveGitDiff, JumpToLineTarget } from "../../hooks/useAppOverlays";
import { getBaseName, joinPath, normalizeSlashes } from "../../services/pathUtils.ts";

const Editor = lazy(() => import("../Editor"));
const InlineGitDiffView = lazy(() => import("../InlineGitDiffView"));

export const EditorSkeleton: Component = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading editor"
    class="w-full h-full bg-bg-canvas flex flex-row overflow-hidden select-none"
  >
    <div class="w-12 bg-bg-canvas border-r border-[#1E1E22] flex flex-col items-end pr-3 pt-3 gap-2 text-xs text-zinc-700 font-mono">
      <div>1</div>
      <div>2</div>
      <div>3</div>
      <div>4</div>
      <div>5</div>
      <div>6</div>
      <div>7</div>
      <div>8</div>
    </div>
    <div class="flex-1 p-3 flex flex-col gap-2.5">
      <div class="h-4 rounded w-48 skeleton-shimmer" />
      <div class="h-4 rounded w-72 skeleton-shimmer" />
      <div class="h-4 rounded w-36 skeleton-shimmer" />
      <div class="h-4 bg-transparent w-8" />
      <div class="h-4 rounded w-64 skeleton-shimmer" />
      <div class="h-4 rounded w-96 skeleton-shimmer" />
      <div class="h-4 rounded w-52 skeleton-shimmer" />
    </div>
  </div>
);

export interface WorkspaceEditorPaneProps {
  openFiles: OpenFileItem[];
  activeFileId: string;
  activeFileName: string;
  activeFilePath: string;
  code: string;
  sketchDir: string;
  isGitRepo: boolean;
  repoRoot: string | null | undefined;
  gitRevision: number;
  jumpToLine: JumpToLineTarget | null;
  activeGitDiff: ActiveGitDiff | null;
  recentFiles: RecentFileItem[];
  onClearGitDiff: () => void;
  onSelectTab: (file: OpenFileItem) => void;
  onCloseTab: (file: OpenFileItem) => void;
  onCloseSketch: () => void;
  onCloseOtherTabs: (file: OpenFileItem) => void;
  onNewFile: () => void;
  onOpenFile: () => void;
  onOpenSketchbook: () => void;
  onOpenExamples: () => void;
  onOpenRecent: (filePath: string) => void;
  onOpenAI: () => void;
  onOpenFileByPath: (filePath: string, fileName: string) => void;
  onCodeChange: (newCode: string) => void;
  onSave: () => void;
  onEditorReady: (fn: () => string) => void;
}

export const WorkspaceEditorPane: Component<WorkspaceEditorPaneProps> = (props) => (
  <>
    <Show when={props.openFiles.length > 0}>
      <EditorTabBar
        openFiles={props.openFiles}
        activeFileId={props.activeFileId}
        activeFileName={props.activeFileName}
        onSelectTab={(file) => {
          props.onClearGitDiff();
          props.onSelectTab(file);
        }}
        onCloseTab={(file) => {
          props.onClearGitDiff();
          props.onCloseTab(file);
        }}
        onCloseSketch={() => {
          props.onClearGitDiff();
          props.onCloseSketch();
        }}
        onCloseOtherTabs={(file) => {
          props.onClearGitDiff();
          props.onCloseOtherTabs(file);
        }}
        onNewFile={() => {
          props.onClearGitDiff();
          props.onNewFile();
        }}
      />
    </Show>

    <div class="flex-1 overflow-hidden relative">
      <Show
        when={props.activeGitDiff}
        fallback={
          <Show
            when={props.openFiles.length > 0 && props.activeFileId}
            fallback={
              <EmptyState
                onNewFile={props.onNewFile}
                onOpenFile={props.onOpenFile}
                onOpenSketchbook={props.onOpenSketchbook}
                onOpenExamples={props.onOpenExamples}
                recentFiles={props.recentFiles}
                onOpenRecent={props.onOpenRecent}
                onOpenAI={props.onOpenAI}
              />
            }
          >
            <Suspense fallback={<EditorSkeleton />}>
              <Editor
                code={props.code}
                fileId={props.activeFileId}
                filePath={props.activeFilePath}
                sketchDir={props.sketchDir}
                isGitRepo={props.isGitRepo}
                gitRevision={props.gitRevision}
                jumpToLine={props.jumpToLine}
                onChange={props.onCodeChange}
                onSave={props.onSave}
                onEditorReady={props.onEditorReady}
              />
            </Suspense>
          </Show>
        }
      >
        {(gitDiffEntry) => (
          <Suspense fallback={<EditorSkeleton />}>
            <InlineGitDiffView
              diff={gitDiffEntry().diff}
              onClose={props.onClearGitDiff}
              onOpenFile={() => {
                const entry = gitDiffEntry();
                const relNorm = normalizeSlashes(entry.diff.filePath);
                const openMatch = props.openFiles.find((f) => {
                  const fp = normalizeSlashes(f.path || "");
                  return fp === relNorm || fp.endsWith(`/${relNorm}`) || f.name === getBaseName(relNorm);
                });
                props.onClearGitDiff();
                if (openMatch) {
                  props.onSelectTab(openMatch);
                } else {
                  const root = props.repoRoot || entry.sketchDir;
                  props.onOpenFileByPath(
                    joinPath(root, entry.diff.filePath),
                    getBaseName(entry.diff.filePath) || entry.diff.filePath
                  );
                }
              }}
            />
          </Suspense>
        )}
      </Show>
    </div>
  </>
);
