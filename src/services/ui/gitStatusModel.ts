import { getBaseName, getDirName } from "../pathUtils.ts";
import type { GitFileEntry, GitStatusSummary } from "../git.ts";

export type GitStatusGroup = "staged" | "modified" | "untracked";

export interface SplitGitPath {
  name: string;
  dir: string;
}

export function splitGitFileName(fullPath: string): SplitGitPath {
  return {
    name: getBaseName(fullPath),
    dir: getDirName(fullPath),
  };
}

export function getRepoDisplayName(repoRoot: string | null | undefined, sketchDir: string): string {
  return getBaseName((repoRoot || sketchDir || "").trim()) || "sketch";
}

export function getGitStatusColor(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (normalized === "?" || normalized === "??" || normalized === "A" || normalized === "U") {
    return "text-[#73C991]";
  }
  if (normalized === "D") return "text-[#F14C4C]";
  return "text-[#E2C08D]";
}

export function getGitStatusLabel(code: string): string {
  const normalized = code.trim().toUpperCase();
  switch (normalized) {
    case "M":
      return "Modified";
    case "A":
      return "Added";
    case "D":
      return "Deleted";
    case "R":
      return "Renamed";
    case "C":
      return "Copied";
    case "U":
      return "Conflict";
    case "?":
    case "??":
      return "Untracked";
    default:
      return "Changed";
  }
}

export function getGitFileExtColor(fileName: string): string {
  if (fileName.endsWith(".ino") || fileName.endsWith(".cpp") || fileName.endsWith(".c")) {
    return "text-accent-text";
  }
  if (fileName.endsWith(".h") || fileName.endsWith(".hpp")) {
    return "text-[#A78BFA]";
  }
  if (fileName.endsWith(".json") || fileName.endsWith(".yaml") || fileName.endsWith(".yml")) {
    return "text-[#FBBF24]";
  }
  return "text-text-muted";
}

export function getUnstagedFiles(status: GitStatusSummary | null | undefined): GitFileEntry[] {
  if (!status) return [];
  return [...status.modified, ...status.untracked];
}

export function countGitChanges(status: GitStatusSummary | null | undefined): {
  staged: number;
  unstaged: number;
  total: number;
} {
  if (!status) return { staged: 0, unstaged: 0, total: 0 };
  const staged = status.staged.length;
  const unstaged = status.modified.length + status.untracked.length;
  return { staged, unstaged, total: staged + unstaged };
}

export function classifyGitStatusEntry(
  statusCode: string,
  staged: boolean
): GitStatusGroup {
  if (staged) return "staged";
  const normalized = statusCode.trim().toUpperCase();
  if (normalized === "?" || normalized === "??" || normalized === "U") {
    return "untracked";
  }
  return "modified";
}
