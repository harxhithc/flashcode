export type HunkDecision = "pending" | "accepted" | "rejected";

export interface DiffHunk {
  id: number;
  originalStartLine: number;
  originalLineCount: number;
  proposedStartLine: number;
  proposedLineCount: number;
  removedLines: string[];
  addedLines: string[];
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.split(/\r?\n/);
}

/**
 * Computes contiguous changed hunks between `original` and `proposed` using
 * Myers/DP longest common subsequence on line sequences.
 */
export function computeLineHunks(original: string, proposed: string): DiffHunk[] {
  const a = splitLines(original);
  const b = splitLines(proposed);
  const n = a.length;
  const m = b.length;

  // Fallback for very large files (>2500 lines) to a single whole-file hunk
  if (n * m > 2_500_000) {
    if (original === proposed) return [];
    return [
      {
        id: 0,
        originalStartLine: 0,
        originalLineCount: n,
        proposedStartLine: 0,
        proposedLineCount: m,
        removedLines: a,
        addedLines: b,
      },
    ];
  }

  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      row[j] =
        a[i] === b[j]
          ? (nextRow[j + 1] ?? 0) + 1
          : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }

  const hunks: DiffHunk[] = [];
  let i = 0;
  let j = 0;
  let active: DiffHunk | null = null;

  const flush = () => {
    if (active) {
      hunks.push(active);
      active = null;
    }
  };

  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      i++;
      j++;
      continue;
    }

    if (!active) {
      active = {
        id: hunks.length,
        originalStartLine: i,
        originalLineCount: 0,
        proposedStartLine: j,
        proposedLineCount: 0,
        removedLines: [],
        addedLines: [],
      };
    }

    const down = i < n ? (dp[i + 1]?.[j] ?? 0) : -1;
    const right = j < m ? (dp[i]?.[j + 1] ?? 0) : -1;
    if (i < n && (j >= m || down >= right)) {
      active.removedLines.push(a[i] ?? "");
      active.originalLineCount++;
      i++;
    } else if (j < m) {
      active.addedLines.push(b[j] ?? "");
      active.proposedLineCount++;
      j++;
    }
  }
  flush();

  return hunks;
}

/**
 * Reconstructs merged text from `original` applying only hunks whose decision
 * is `"accepted"` (while keeping original lines for `"rejected"` / `"pending"`).
 */
export function applySelectedHunks(
  original: string,
  hunks: DiffHunk[],
  decisions: Record<number, HunkDecision>
): string {
  if (hunks.length === 0) return original;
  const origLines = splitLines(original);
  const out: string[] = [];
  let cursor = 0;

  for (const hunk of hunks) {
    while (cursor < hunk.originalStartLine && cursor < origLines.length) {
      out.push(origLines[cursor] ?? "");
      cursor++;
    }
    const decision = decisions[hunk.id] ?? "pending";
    if (decision === "accepted") {
      out.push(...hunk.addedLines);
    } else {
      out.push(...hunk.removedLines);
    }
    cursor = hunk.originalStartLine + hunk.originalLineCount;
  }

  while (cursor < origLines.length) {
    out.push(origLines[cursor] ?? "");
    cursor++;
  }

  return out.join("\n");
}
