import { getErrorMessage, isTauri } from "./utils.ts";
import { invokeCommand } from "./ipc.ts";
import { logger } from "./logger.ts";

export const MAX_COMMIT_DIFF_CHARS = 12_288;
export const GIT_WORKSPACE_CHANGED_EVENT = "git-workspace-changed";

export interface GitWorkspaceChangedEvent {
  windowLabel: string;
  sketchDir: string;
  repoRoot: string | null;
  reason: string;
  seq: number;
}

export interface GitWatchStatus {
  watching: boolean;
  watchedDir: string | null;
  repoRoot: string | null;
}

export interface GitRepoInfo {
  gitAvailable: boolean;
  isRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  hasGitignore: boolean;
  error: string | null;
}

export interface GitFileEntry {
  path: string;
  status: string;
}

export interface GitStatusSummary {
  gitAvailable: boolean;
  isRepo: boolean;
  branch: string;
  hasUpstream: boolean;
  hasRemote: boolean;
  remoteUrl: string | null;
  ahead: number;
  behind: number;
  staged: GitFileEntry[];
  modified: GitFileEntry[];
  untracked: GitFileEntry[];
  totalChanged: number;
}

export interface GitDiffHunk {
  kind: "added" | "modified" | "deleted";
  startLine: number;
  endLine: number;
}

export interface GitFileDiff {
  filePath: string;
  staged: boolean;
  originalContent: string;
  currentContent: string;
  hunks: GitDiffHunk[];
  rawDiff: string;
}

export interface GitBranchInfo {
  name: string;
  isCurrent: boolean;
}

export interface GitCommitGraphEntry {
  hash: string;
  message: string;
  author: string;
  relativeTime: string;
  refs: string[];
}

const FALLBACK_REPO_INFO: GitRepoInfo = {
  gitAvailable: false,
  isRepo: false,
  repoRoot: null,
  branch: null,
  hasGitignore: false,
  error: "Git integration requires the FlashCode Desktop (Tauri) runtime.",
};

const FALLBACK_STATUS: GitStatusSummary = {
  gitAvailable: false,
  isRepo: false,
  branch: "",
  hasUpstream: false,
  hasRemote: false,
  remoteUrl: null,
  ahead: 0,
  behind: 0,
  staged: [],
  modified: [],
  untracked: [],
  totalChanged: 0,
};

export function capStagedDiffForPrompt(diff: string, maxChars = MAX_COMMIT_DIFF_CHARS): string {
  const trimmed = diff.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n\n... [diff truncated at ${maxChars} chars]`;
}

export function cleanGeneratedCommitMessage(raw: string): string {
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/```/g, "")
    .trim();
  const firstLine =
    stripped
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "";
  return firstLine.replace(/^["'`]+|["'`]+$/g, "").slice(0, 120);
}

export async function gitWatchWorkspace(
  windowLabel: string,
  sketchDir: string
): Promise<GitWatchStatus> {
  if (!isTauri()) {
    return { watching: false, watchedDir: null, repoRoot: null };
  }
  try {
    return await invokeCommand<GitWatchStatus>("git_watch_workspace", {
      windowLabel,
      sketchDir,
    });
  } catch (err: unknown) {
    logger.debug("git", "git_watch_workspace failed", err);
    return { watching: false, watchedDir: null, repoRoot: null };
  }
}

export async function gitRepoInfo(sketchDir: string): Promise<GitRepoInfo> {
  if (!isTauri() || !sketchDir.trim()) return FALLBACK_REPO_INFO;
  try {
    return (await invokeCommand<GitRepoInfo | null>("git_repo_info", { sketchDir })) ?? FALLBACK_REPO_INFO;
  } catch (err: unknown) {
    return { ...FALLBACK_REPO_INFO, error: getErrorMessage(err) };
  }
}

export async function gitInitRepo(sketchDir: string): Promise<GitRepoInfo> {
  if (!isTauri()) {
    throw new Error("Initializing a Git repository requires FlashCode Desktop.");
  }
  return invokeCommand<GitRepoInfo>("git_init_repo", { sketchDir });
}

export async function gitEnsureGitignore(sketchDir: string): Promise<boolean> {
  if (!isTauri() || !sketchDir.trim()) return false;
  return invokeCommand<boolean>("git_ensure_gitignore", { sketchDir });
}

export async function gitStatus(sketchDir: string): Promise<GitStatusSummary> {
  if (!isTauri() || !sketchDir.trim()) return FALLBACK_STATUS;
  try {
    return (await invokeCommand<GitStatusSummary | null>("git_status", { sketchDir })) ?? FALLBACK_STATUS;
  } catch (err: unknown) {
    logger.warn("git", "git_status failed", err);
    return FALLBACK_STATUS;
  }
}

export async function gitStageFiles(sketchDir: string, paths: string[]): Promise<void> {
  if (!isTauri() || paths.length === 0) return;
  await invokeCommand<void>("git_stage_files", { sketchDir, paths });
}

export async function gitUnstageFiles(sketchDir: string, paths: string[]): Promise<void> {
  if (!isTauri() || paths.length === 0) return;
  await invokeCommand<void>("git_unstage_files", { sketchDir, paths });
}

export async function gitDiscardFile(sketchDir: string, path: string): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand<void>("git_discard_file", { sketchDir, path });
}

export async function gitFileDiff(
  sketchDir: string,
  filePath: string,
  staged = false
): Promise<GitFileDiff | null> {
  if (!isTauri() || !sketchDir.trim() || !filePath.trim()) return null;
  try {
    return await invokeCommand<GitFileDiff>("git_file_diff", {
      sketchDir,
      filePath,
      staged,
    });
  } catch (err: unknown) {
    logger.warn("git", "git_file_diff failed", err);
    return null;
  }
}

export async function gitStagedDiffText(sketchDir: string): Promise<string> {
  if (!isTauri() || !sketchDir.trim()) return "";
  return invokeCommand<string>("git_staged_diff_text", { sketchDir });
}

export async function gitCommit(sketchDir: string, message: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Committing requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_commit", { sketchDir, message });
}

export async function gitListBranches(sketchDir: string): Promise<GitBranchInfo[]> {
  if (!isTauri() || !sketchDir.trim()) return [];
  try {
    return await invokeCommand<GitBranchInfo[]>("git_list_branches", { sketchDir });
  } catch (err: unknown) {
    logger.warn("git", "git list operation failed", err);
    return [];
  }
}

export async function gitCheckoutBranch(
  sketchDir: string,
  branch: string,
  create = false
): Promise<void> {
  if (!isTauri()) return;
  await invokeCommand<void>("git_checkout_branch", { sketchDir, branch, create });
}

export async function gitPull(sketchDir: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Git pull requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_pull", { sketchDir });
}

export async function gitPush(sketchDir: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Git push requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_push", { sketchDir });
}

export async function gitPublishBranch(sketchDir: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Publishing branch requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_publish_branch", { sketchDir });
}

export async function gitPublishToGitHub(
  sketchDir: string,
  repoName: string,
  isPrivate: boolean
): Promise<string> {
  if (!isTauri()) {
    throw new Error("Publishing to GitHub requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_publish_to_github", {
    sketchDir,
    repoName,
    private: isPrivate,
  });
}

export async function gitAddRemote(
  sketchDir: string,
  name: string,
  url: string
): Promise<void> {
  if (!isTauri()) {
    throw new Error("Configuring remote requires FlashCode Desktop.");
  }
  await invokeCommand<void>("git_add_remote", { sketchDir, name, url });
}

export async function gitFetch(sketchDir: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Git fetch requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_fetch", { sketchDir });
}

export async function gitSync(sketchDir: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Git sync requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_sync", { sketchDir });
}

export async function gitStashPush(sketchDir: string, message?: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Git stash requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_stash_push", {
    sketchDir,
    message: message || null,
  });
}

export async function gitStashPop(sketchDir: string): Promise<string> {
  if (!isTauri()) {
    throw new Error("Git stash pop requires FlashCode Desktop.");
  }
  return invokeCommand<string>("git_stash_pop", { sketchDir });
}

export async function gitCommitGraph(
  sketchDir: string,
  limit = 15
): Promise<GitCommitGraphEntry[]> {
  if (!isTauri() || !sketchDir.trim()) return [];
  try {
    return await invokeCommand<GitCommitGraphEntry[]>("git_commit_graph", {
      sketchDir,
      limit,
    });
  } catch (err: unknown) {
    logger.warn("git", "git list operation failed", err);
    return [];
  }
}

export async function gitCreateCheckpoint(
  sketchDir: string,
  label: string
): Promise<string | null> {
  if (!isTauri() || !sketchDir.trim()) return null;
  try {
    return await invokeCommand<string | null>("git_create_checkpoint", { sketchDir, label });
  } catch (err: unknown) {
    logger.warn("git", "git_file_diff failed", err);
    return null;
  }
}

export async function gitRestoreCheckpoint(
  sketchDir: string,
  checkpointId: string
): Promise<void> {
  if (!isTauri()) {
    throw new Error("Restoring Git checkpoints requires FlashCode Desktop.");
  }
  await invokeCommand<void>("git_restore_checkpoint", { sketchDir, checkpointId });
}

export async function generateCommitMessage(
  stagedDiff: string,
  deps?: {
    askAi?: (prompt: string) => Promise<{ reply?: string; error?: string }>;
  }
): Promise<{ message?: string; error?: string }> {
  const capped = capStagedDiffForPrompt(stagedDiff);
  if (!capped) {
    return { error: "Stage at least one file before generating a commit message." };
  }

  const prompt = [
    "Generate a single concise Conventional Commit message (e.g., `feat(sensor): add BME280 I2C retry logic`) for the following staged Git diff.",
    "Return ONLY the commit message line with no markdown, quotes, or explanation.",
    "",
    "```diff",
    capped,
    "```",
  ].join("\n");

  if (deps?.askAi) {
    const res = await deps.askAi(prompt);
    if (res.error) return { error: res.error };
    const cleaned = cleanGeneratedCommitMessage(res.reply || "");
    return cleaned ? { message: cleaned } : { error: "AI returned an empty commit message." };
  }

  const aiMod = await import("./ai.ts");
  const res = await aiMod.chatWithFlash(prompt, "", null, null, []);
  if (res.error) {
    return { error: res.error };
  }
  const cleaned = cleanGeneratedCommitMessage(res.reply || "");
  return cleaned ? { message: cleaned } : { error: "AI returned an empty commit message." };
}
