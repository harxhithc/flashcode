import { getBaseName, normalizePathKey } from "../pathUtils.ts";

export interface FileTabLike {
  id: string;
  name: string;
  path: string;
  content: string;
  isDirty: boolean;
}

export function isOnlyBlankSketch<T extends FileTabLike>(
  tabs: readonly T[],
  defaultSketchContent: string
): boolean {
  if (tabs.length !== 1) return false;
  const first = tabs[0];
  return Boolean(
    first !== undefined &&
      !first.path &&
      !first.isDirty &&
      first.content === defaultSketchContent
  );
}

export function syncActiveTabContent<T extends FileTabLike>(
  tabs: readonly T[],
  activeId: string,
  liveContent: string,
  liveDirty: boolean
): T[] {
  if (!activeId) return [...tabs];
  return tabs.map((tab) =>
    tab.id === activeId ? { ...tab, content: liveContent, isDirty: liveDirty } : tab
  );
}

export function mergeLoadedSketchTabs<T extends FileTabLike>(
  currentTabs: readonly T[],
  loadedTabs: readonly T[],
  defaultSketchContent: string,
  caseInsensitive = false
): T[] {
  if (currentTabs.length === 0 || isOnlyBlankSketch(currentTabs, defaultSketchContent)) {
    return [...loadedTabs];
  }
  const hasDirty = currentTabs.some((t) => t.isDirty);
  if (!hasDirty) {
    return [...loadedTabs];
  }
  const loadedPaths = new Set(loadedTabs.map((t) => normalizePathKey(t.path, caseInsensitive)));
  const preserved = currentTabs.filter(
    (t) => !loadedPaths.has(normalizePathKey(t.path, caseInsensitive))
  );
  return [...preserved, ...loadedTabs];
}

export function closeFileTab<T extends FileTabLike>(
  tabs: readonly T[],
  activeId: string,
  closeId: string
): { remaining: T[]; nextActive: T | null } {
  const remaining = tabs.filter((t) => t.id !== closeId);
  if (remaining.length === 0) {
    return { remaining: [], nextActive: null };
  }
  if (closeId !== activeId) {
    const current = remaining.find((t) => t.id === activeId) ?? remaining[0] ?? null;
    return { remaining, nextActive: current };
  }
  const closedIndex = tabs.findIndex((t) => t.id === closeId);
  const nextIndex = closedIndex < 0 ? 0 : Math.min(closedIndex, remaining.length - 1);
  return { remaining, nextActive: remaining[nextIndex] ?? null };
}

export function closeSketchTabs<T extends FileTabLike>(
  tabs: readonly T[],
  sketchDir: string,
  caseInsensitive = false
): { remaining: T[]; nextActive: T | null } {
  if (!sketchDir.trim()) {
    return { remaining: [], nextActive: null };
  }
  const normalizedDir = normalizePathKey(sketchDir, caseInsensitive);
  const remaining = tabs.filter((t) => {
    if (!t.path) return true;
    const normalizedPath = normalizePathKey(t.path, caseInsensitive);
    return normalizedPath !== normalizedDir && !normalizedPath.startsWith(`${normalizedDir}/`);
  });
  return {
    remaining,
    nextActive: remaining[0] ?? null,
  };
}

export function keepOnlyTab<T extends FileTabLike>(keepFile: T): {
  remaining: T[];
  nextActive: T;
} {
  return {
    remaining: [keepFile],
    nextActive: keepFile,
  };
}

export function findMatchingAgentTabIndex<T extends FileTabLike>(
  tabs: readonly T[],
  fileNameOrRel: string,
  absPath?: string,
  caseInsensitive = false
): number {
  const normRel = normalizePathKey(fileNameOrRel, caseInsensitive).replace(/^\/+/, "");
  const baseName = getBaseName(normRel) || normRel;
  const absNorm = absPath ? normalizePathKey(absPath, caseInsensitive) : "";

  return tabs.findIndex((f) => {
    const fNorm = f.path ? normalizePathKey(f.path, caseInsensitive) : "";
    if (absNorm && fNorm && fNorm === absNorm) return true;
    const fNameNorm = normalizePathKey(f.name, caseInsensitive);
    return fNameNorm === normRel || fNameNorm === baseName;
  });
}

export function pathMatchesTargets(
  filePath: string,
  targetPaths?: readonly string[],
  caseInsensitive = false
): boolean {
  if (!targetPaths || targetPaths.length === 0) return true;
  const norm = normalizePathKey(filePath, caseInsensitive);
  return targetPaths.some((raw) => {
    const t = normalizePathKey(raw, caseInsensitive);
    return norm === t || norm.endsWith(`/${t}`) || t.endsWith(`/${norm}`);
  });
}

export interface UploadOwnerTarget {
  fileId: string;
  sketchDir: string;
}

/** Returns true when none of the remaining open tabs still belong to the active upload's sketch. */
export function isUploadOwnerClosed<T extends FileTabLike>(
  owner: UploadOwnerTarget | null,
  remainingTabs: readonly T[],
  caseInsensitive = false
): boolean {
  if (!owner) return false;
  if (remainingTabs.length === 0) return true;
  const normOwnerDir = owner.sketchDir.trim()
    ? normalizePathKey(owner.sketchDir, caseInsensitive)
    : "";
  if (!normOwnerDir) {
    return !remainingTabs.some((t) => t.id === owner.fileId);
  }
  return !remainingTabs.some((t) => {
    if (!t.path) return false;
    const normPath = normalizePathKey(t.path, caseInsensitive);
    return normPath === normOwnerDir || normPath.startsWith(`${normOwnerDir}/`);
  });
}
