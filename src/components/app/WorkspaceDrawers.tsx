import { Component, Show, Suspense, lazy } from "solid-js";
import type { ActiveTab } from "../Sidebar";
import type { OpenFileItem } from "../TopBar";
import type { BoardInfo } from "../../services/hardware";
import type {
  GitBranchInfo,
  GitCommitGraphEntry,
  GitRepoInfo,
  GitStatusSummary,
} from "../../services/git";
import type { PinScanReport } from "../../services/pinScanner";
import type { RecentFileItem } from "../FileExplorerDrawer";
import type { SketchbookEntry } from "../../types/api.ts";
import { getBaseName } from "../../services/pathUtils.ts";
import { DrawerSkeleton } from "../ui/Skeletons";

const FileExplorerDrawer = lazy(() =>
  import("../FileExplorerDrawer").then((m) => ({ default: m.FileExplorerDrawer }))
);
const GitDrawer = lazy(() => import("../GitDrawer").then((m) => ({ default: m.GitDrawer })));
const PinoutDrawer = lazy(() =>
  import("../PinoutDrawer").then((m) => ({ default: m.PinoutDrawer }))
);
const BoardsDrawer = lazy(() =>
  import("../BoardsDrawer").then((m) => ({ default: m.BoardsDrawer }))
);
const LibraryManagerDrawer = lazy(() =>
  import("../LibraryManagerDrawer").then((m) => ({ default: m.LibraryManagerDrawer }))
);
const DownloadsDrawer = lazy(() =>
  import("../DownloadsDrawer").then((m) => ({ default: m.DownloadsDrawer }))
);

export interface WorkspaceDrawersProps {
  activeTab: ActiveTab;
  filesEverOpened: boolean;
  gitEverOpened: boolean;
  downloadsEverOpened: boolean;
  onDownloadCountChange: (count: number) => void;
  examplesFocusSeq: number;
  onCloseTab: () => void;
  openFiles: OpenFileItem[];
  activeFileId: string;
  activeFilePath: string;
  activeFileName: string;
  recentFiles: RecentFileItem[];
  onSelectFile: (file: OpenFileItem) => void;
  onOpenFileByPath: (filePath: string, fileName: string) => void;
  onCloseFile: (file: OpenFileItem) => void;
  onNewFile: () => void;
  onOpenFile: () => void;
  onClearRecents: () => void;
  onRemoveRecent: (path: string) => void;
  onOpenSketchFromSketchbook: (item: SketchbookEntry) => void;
  onAddNewTabToSketch: (fileName: string) => void;
  sketchDir: string;
  isVirtualSketch: boolean;
  repoInfo: GitRepoInfo | null;
  gitStatus: GitStatusSummary | null;
  gitBranches: GitBranchInfo[];
  gitGraphCommits: GitCommitGraphEntry[];
  gitIsLoading: boolean;
  gitStatusError: string | null;
  onRefreshGit: () => Promise<void> | void;
  onAfterGitMutate: (mutatedPath?: string) => void;
  onOpenGitDiff: (filePath: string, staged: boolean) => void;
  selectedBoard: BoardInfo | null;
  boards: BoardInfo[];
  onSelectBoard: (board: BoardInfo) => void;
  onBoardsUpdated: (boards: BoardInfo[]) => void;
  pinScanReport: PinScanReport | null;
  isScanningPins: boolean;
  onRefreshPinScan: () => void;
  onJumpToPin: (file: string, line: number) => void;
  librarySearchSeed: string | undefined;
  onLibraryChanged: () => void;
  onCloseLibraries: () => void;
  onLog: (msg: string) => void;
}

export const WorkspaceDrawers: Component<WorkspaceDrawersProps> = (props) => (
  <>
    <Show when={props.filesEverOpened}>
      <Suspense
        fallback={
          <Show when={props.activeTab === "files"}>
            <DrawerSkeleton side="left" widthClass="w-72" label="Loading Sketches & Files" />
          </Show>
        }
      >
        <FileExplorerDrawer
          isOpen={props.activeTab === "files"}
          onClose={props.onCloseTab}
          openFiles={props.openFiles}
          activeFileId={props.activeFileId}
          activeFilePath={props.activeFilePath}
          activeFileName={props.activeFileName}
          recentFiles={props.recentFiles}
          onSelectFile={props.onSelectFile}
          onOpenRecentFile={(p) => props.onOpenFileByPath(p, getBaseName(p) || "sketch.ino")}
          onCloseFile={props.onCloseFile}
          onNewFile={props.onNewFile}
          onOpenFile={props.onOpenFile}
          onClearRecents={props.onClearRecents}
          onRemoveRecent={props.onRemoveRecent}
          onOpenSketchFromSketchbook={props.onOpenSketchFromSketchbook}
          onAddNewTabToSketch={props.onAddNewTabToSketch}
          examplesFocusSeq={props.examplesFocusSeq}
        />
      </Suspense>
    </Show>

    <Show when={props.gitEverOpened}>
      <Suspense
        fallback={
          <Show when={props.activeTab === "git"}>
            <DrawerSkeleton side="left" widthClass="w-72" label="Loading Source Control" />
          </Show>
        }
      >
        <GitDrawer
          isOpen={props.activeTab === "git"}
          onClose={props.onCloseTab}
          sketchDir={props.sketchDir}
          isVirtualSketch={props.isVirtualSketch}
          repoInfo={props.repoInfo}
          status={props.gitStatus}
          branches={props.gitBranches}
          graphCommits={props.gitGraphCommits}
          isLoading={props.gitIsLoading}
          statusError={props.gitStatusError}
          onRefresh={props.onRefreshGit}
          onAfterMutate={props.onAfterGitMutate}
          onOpenDiff={props.onOpenGitDiff}
        />
      </Suspense>
    </Show>

    <Show when={props.activeTab === "pinout"}>
      <Suspense
        fallback={
          <DrawerSkeleton side="left" widthClass="w-72" label="Loading Pinout & Conflicts" />
        }
      >
        <PinoutDrawer
          fqbn={props.selectedBoard?.fqbn || "arduino:avr:uno"}
          report={props.pinScanReport}
          isScanning={props.isScanningPins}
          onRefresh={props.onRefreshPinScan}
          onJumpToLine={props.onJumpToPin}
          onClose={props.onCloseTab}
        />
      </Suspense>
    </Show>

    <Show when={props.activeTab === "boards"}>
      <Suspense
        fallback={<DrawerSkeleton side="left" widthClass="w-72" label="Loading Boards Manager" />}
      >
        <BoardsDrawer
          isOpen={true}
          boards={props.boards}
          selectedBoard={props.selectedBoard}
          onSelect={props.onSelectBoard}
          onBoardsUpdated={props.onBoardsUpdated}
          onLog={props.onLog}
          onClose={props.onCloseTab}
        />
      </Suspense>
    </Show>

    <Show when={props.activeTab === "libraries"}>
      <Suspense
        fallback={
          <DrawerSkeleton side="left" widthClass="w-72" label="Loading Library Manager" />
        }
      >
        <LibraryManagerDrawer
          isOpen={true}
          initialQuery={props.librarySearchSeed}
          onLibraryChanged={props.onLibraryChanged}
          onClose={props.onCloseLibraries}
          onLog={props.onLog}
        />
      </Suspense>
    </Show>

    <Show when={props.downloadsEverOpened}>
      <Suspense
        fallback={
          <Show when={props.activeTab === "downloads"}>
            <DrawerSkeleton side="left" widthClass="w-72" label="Loading Downloads" />
          </Show>
        }
      >
        <DownloadsDrawer
          isOpen={props.activeTab === "downloads"}
          onClose={props.onCloseTab}
          onCountChange={props.onDownloadCountChange}
        />
      </Suspense>
    </Show>
  </>
);
