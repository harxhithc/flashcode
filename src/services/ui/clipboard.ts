// SPDX-License-Identifier: Apache-2.0
/**
 * Hardened plain-text clipboard helper and console copy-text builder.
 * Node-22 erasable TypeScript with zero DOM or Solid dependencies at import time.
 */
import { stripAnsi } from "../ansi.ts";

export type CopyFeedbackState = "idle" | "copied" | "failed" | "empty";

export type CopyResult =
  | { ok: true; method: "execCommand" | "clipboard-api" }
  | { ok: false; reason: "empty" }
  | { ok: false; reason: "failed"; error: unknown };

export interface ConsoleCopySource {
  serialDisplayMode: "text" | "hex";
  hexDumpLines: readonly string[];
  allLogs: () => readonly string[];
  filteredLogs: readonly string[] | null;
}

interface TextareaLike {
  value: string;
  tabIndex: number;
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  focus(options?: { preventScroll?: boolean }): void;
  select(): void;
  setSelectionRange(start: number, end: number): void;
  remove(): void;
}

interface SelectionLike {
  readonly rangeCount: number;
  getRangeAt(index: number): { cloneRange(): unknown };
  removeAllRanges(): void;
  addRange(range: unknown): void;
}

interface FocusableLike {
  isConnected?: boolean;
  focus(options?: { preventScroll?: boolean }): void;
}

export interface ClipboardRuntime {
  doc?: {
    body?: { appendChild(node: TextareaLike): unknown } | null;
    activeElement?: unknown;
    createElement(tag: "textarea"): TextareaLike;
    execCommand?(commandId: string): boolean;
    getSelection?(): SelectionLike | null;
  } | null | undefined;
  nav?: {
    clipboard?: {
      writeText?(text: string): Promise<void>;
    } | null;
  } | null | undefined;
}

/** Builds plain-text payload matching the visible Monitor mode (hex dump, filtered view, or full log). */
export function buildConsoleCopyText(source: ConsoleCopySource): string {
  if (source.serialDisplayMode === "hex") {
    return source.hexDumpLines.join("\n");
  }
  const lines = source.filteredLogs !== null ? source.filteredLogs : source.allLogs();
  return lines.map(stripAnsi).join("\n");
}

function isFocusable(el: unknown): el is FocusableLike {
  return typeof el === "object" && el !== null && typeof (el as FocusableLike).focus === "function";
}

function copyViaExecCommandSync(text: string, doc: ClipboardRuntime["doc"]): boolean {
  if (!doc?.body || typeof doc.execCommand !== "function") {
    return false;
  }

  const prevActive = doc.activeElement;
  const selection = typeof doc.getSelection === "function" ? doc.getSelection() : null;
  const savedRanges: unknown[] = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i++) {
      try {
        savedRanges.push(selection.getRangeAt(i).cloneRange());
      } catch {
        // Ignore stale selection ranges before copying.
      }
    }
  }

  const textarea = doc.createElement("textarea");
  textarea.value = text;
  textarea.tabIndex = -1;
  textarea.setAttribute("aria-hidden", "true");
  // Mount off-screen on document.body (outside select-none toolbars) without display/visibility/opacity
  // hiding or readonly, which cause WebKitGTK 4.1 to silently refuse execCommand("copy").
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.width = "1px";
  textarea.style.height = "1px";
  textarea.style.padding = "0";
  textarea.style.border = "0";
  textarea.style.outline = "none";
  textarea.style.margin = "0";
  textarea.style.fontSize = "12px";
  textarea.style.whiteSpace = "pre";
  textarea.style.userSelect = "text";
  textarea.style.webkitUserSelect = "text";

  try {
    doc.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return doc.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (selection) {
      try {
        selection.removeAllRanges();
        for (const range of savedRanges) {
          selection.addRange(range);
        }
      } catch {
        // Ignore detached ranges after teardown.
      }
    }
    if (
      isFocusable(prevActive) &&
      (prevActive as unknown) !== doc.body &&
      prevActive.isConnected !== false
    ) {
      try {
        prevActive.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration errors.
      }
    }
  }
}

function defaultRuntime(): ClipboardRuntime {
  return {
    doc: typeof document !== "undefined" ? (document as unknown as ClipboardRuntime["doc"]) : null,
    nav: typeof navigator !== "undefined" ? (navigator as unknown as ClipboardRuntime["nav"]) : null,
  };
}

/**
 * Copies text to the OS clipboard. Runs synchronous `execCommand("copy")` first while the
 * click gesture is still active (WebKitGTK drops transient user activation across rejected
 * `navigator.clipboard.writeText` promises), then falls back to the async Clipboard API.
 */
export async function copyTextToClipboard(
  rawText: string,
  runtime?: ClipboardRuntime
): Promise<CopyResult> {
  const normalized = rawText.replace(/\r\n?/g, "\n");
  if (normalized.length === 0) {
    return { ok: false, reason: "empty" };
  }

  const rt = runtime ?? defaultRuntime();
  if (copyViaExecCommandSync(normalized, rt.doc)) {
    return { ok: true, method: "execCommand" };
  }

  const writeText = rt.nav?.clipboard?.writeText;
  if (typeof writeText === "function") {
    try {
      await writeText.call(rt.nav?.clipboard, normalized);
      return { ok: true, method: "clipboard-api" };
    } catch (error: unknown) {
      return { ok: false, reason: "failed", error };
    }
  }

  return {
    ok: false,
    reason: "failed",
    error: new Error("Clipboard API unavailable and execCommand('copy') returned false."),
  };
}
