import type {
  GitBranchInfo,
  GitCommitGraphEntry,
  GitRepoInfo,
  GitStatusSummary,
  GitWatchStatus,
  GitWorkspaceChangedEvent,
} from "./git.ts";
import { isVirtualSketchPath, normalizeSlashes } from "./pathUtils.ts";
import { getErrorMessage } from "./utils.ts";

export interface SourceControlSnapshot {
  sketchDir: string;
  isVirtual: boolean;
  repoInfo: GitRepoInfo | null;
  status: GitStatusSummary | null;
  branches: GitBranchInfo[];
  graphCommits: GitCommitGraphEntry[];
  changedCount: number;
  isLoading: boolean;
  error: string | null;
  revision: number;
}

export interface SourceControlDeps {
  windowLabel: string;
  fetchRepoInfo: (sketchDir: string) => Promise<GitRepoInfo>;
  fetchStatus: (sketchDir: string) => Promise<GitStatusSummary>;
  fetchBranches: (sketchDir: string) => Promise<GitBranchInfo[]>;
  fetchCommitGraph: (sketchDir: string, limit?: number) => Promise<GitCommitGraphEntry[]>;
  watchWorkspace: (windowLabel: string, sketchDir: string) => Promise<GitWatchStatus>;
  onSnapshot: (snapshot: SourceControlSnapshot) => void;
  now?: () => number;
}

export interface RefreshOptions {
  includeDetails?: boolean;
  silent?: boolean;
}

export const INITIAL_SOURCE_CONTROL_SNAPSHOT: SourceControlSnapshot = {
  sketchDir: "",
  isVirtual: false,
  repoInfo: null,
  status: null,
  branches: [],
  graphCommits: [],
  changedCount: 0,
  isLoading: false,
  error: null,
  revision: 0,
};

const FOCUS_REVALIDATE_COOLDOWN_MS = 600;
const COMMIT_GRAPH_LIMIT = 12;

export function createSourceControlController(deps: SourceControlDeps) {
  let state: SourceControlSnapshot = { ...INITIAL_SOURCE_CONTROL_SNAPSHOT };
  let workspaceEpoch = 0;
  let requestSeq = 0;
  let detailsRequested = false;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFocusRevalidateAt = 0;
  let disposed = false;

  const nowFn = deps.now ?? (() => Date.now());

  const emitSnapshot = (next: SourceControlSnapshot) => {
    state = next;
    if (!disposed) {
      deps.onSnapshot(next);
    }
  };

  const cancelScheduledRefresh = () => {
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  };

  const clearForDirectory = (dir: string, isVirtual: boolean) => {
    cancelScheduledRefresh();
    workspaceEpoch += 1;
    requestSeq += 1;
    emitSnapshot({
      sketchDir: dir,
      isVirtual,
      repoInfo: null,
      status: null,
      branches: [],
      graphCommits: [],
      changedCount: 0,
      isLoading: false,
      error: null,
      revision: state.revision + 1,
    });
  };

  const setSketchDir = (nextDir: string) => {
    if (disposed) return;
    const trimmed = nextDir.trim();
    if (trimmed === state.sketchDir) return;

    const isVirtual = Boolean(trimmed) && isVirtualSketchPath(trimmed);
    clearForDirectory(trimmed, isVirtual);

    if (!trimmed || isVirtual) {
      void deps.watchWorkspace(deps.windowLabel, "");
      return;
    }

    void deps.watchWorkspace(deps.windowLabel, trimmed);
    void refresh({ includeDetails: detailsRequested });
  };

  const refresh = async (opts?: RefreshOptions): Promise<void> => {
    if (disposed) return;
    const dir = state.sketchDir;
    const isVirtual = state.isVirtual;
    if (!dir || isVirtual) {
      return;
    }

    cancelScheduledRefresh();
    const epoch = workspaceEpoch;
    const seq = ++requestSeq;
    const wantDetails = opts?.includeDetails ?? detailsRequested;

    if (!opts?.silent) {
      emitSnapshot({
        ...state,
        isLoading: true,
        error: null,
      });
    }

    try {
      const info = await deps.fetchRepoInfo(dir);
      if (disposed || epoch !== workspaceEpoch || seq !== requestSeq) {
        return;
      }

      if (info.gitAvailable && info.isRepo) {
        const [st, br, graph] = await Promise.all([
          deps.fetchStatus(dir),
          wantDetails ? deps.fetchBranches(dir) : Promise.resolve(state.branches),
          wantDetails
            ? deps.fetchCommitGraph(dir, COMMIT_GRAPH_LIMIT)
            : Promise.resolve(state.graphCommits),
        ]);
        if (disposed || epoch !== workspaceEpoch || seq !== requestSeq) {
          return;
        }
        emitSnapshot({
          ...state,
          repoInfo: info,
          status: st,
          branches: wantDetails ? br : [],
          graphCommits: wantDetails ? graph : [],
          changedCount: st.totalChanged,
          isLoading: false,
          error: null,
          revision: state.revision + 1,
        });
      } else {
        emitSnapshot({
          ...state,
          repoInfo: info,
          status: null,
          branches: [],
          graphCommits: [],
          changedCount: 0,
          isLoading: false,
          error: null,
          revision: state.revision + 1,
        });
      }
    } catch (err: unknown) {
      if (disposed || epoch !== workspaceEpoch || seq !== requestSeq) {
        return;
      }
      emitSnapshot({
        ...state,
        isLoading: false,
        error: getErrorMessage(err),
      });
    }
  };

  const scheduleRefresh = (delayMs = 120, opts?: RefreshOptions) => {
    if (disposed || !state.sketchDir || state.isVirtual) return;
    cancelScheduledRefresh();
    const epoch = workspaceEpoch;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (disposed || epoch !== workspaceEpoch) return;
      void refresh(opts);
    }, Math.max(0, delayMs));
  };

  const setDrawerOpen = (isOpen: boolean) => {
    if (disposed) return;
    const prev = detailsRequested;
    detailsRequested = isOpen;
    if (isOpen && !prev && state.sketchDir && !state.isVirtual) {
      void refresh({ includeDetails: true });
    }
  };

  const handleWorkspaceEvent = (event: GitWorkspaceChangedEvent) => {
    if (disposed || !state.sketchDir || state.isVirtual) return;
    if (event.windowLabel && event.windowLabel !== deps.windowLabel) {
      return;
    }
    const currentNorm = normalizeSlashes(state.sketchDir).replace(/\/+$/, "");
    const eventDirNorm = normalizeSlashes(event.sketchDir || "").replace(/\/+$/, "");
    const eventRootNorm = normalizeSlashes(event.repoRoot || "").replace(/\/+$/, "");
    const matchesDir =
      eventDirNorm === currentNorm ||
      (Boolean(eventRootNorm) &&
        (currentNorm === eventRootNorm || currentNorm.startsWith(`${eventRootNorm}/`)));
    if (!matchesDir) {
      return;
    }
    scheduleRefresh(40, { includeDetails: detailsRequested, silent: true });
  };

  const handleFocusRevalidate = () => {
    if (disposed || !state.sketchDir || state.isVirtual) return;
    const ts = nowFn();
    if (ts - lastFocusRevalidateAt < FOCUS_REVALIDATE_COOLDOWN_MS) {
      return;
    }
    lastFocusRevalidateAt = ts;
    scheduleRefresh(50, { includeDetails: detailsRequested, silent: true });
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelScheduledRefresh();
    workspaceEpoch += 1;
    requestSeq += 1;
    void deps.watchWorkspace(deps.windowLabel, "");
  };

  return {
    getSnapshot: () => state,
    setSketchDir,
    setDrawerOpen,
    refresh,
    scheduleRefresh,
    handleWorkspaceEvent,
    handleFocusRevalidate,
    dispose,
  };
}
