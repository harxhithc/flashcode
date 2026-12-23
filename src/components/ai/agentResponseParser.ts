// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

export interface ParsedFileEdit {
  path: string | null;
  content: string;
}

export interface ParsedAgentResponse {
  summaryText: string;
  proposedCode: string | null;
  proposedFiles: ParsedFileEdit[];
  hasCompile: boolean;
  hasFlash: boolean;
  targetBoardFqbn: string | null;
}

export interface ParsedProviderError {
  isError: boolean;
  isQuota: boolean;
  title: string;
  detail: string;
}

function stripOuterFence(raw: string): string {
  const lines = raw.trim().replace(/\r\n/g, "\n").split("\n");
  if (
    lines.length > 0 &&
    /^```(?:cpp|c\+\+|c|arduino|ino|hpp|h|yaml|yml|text)?(?:\s+[^\n]+)?\s*$/i.test(
      (lines[0] ?? "").trim()
    )
  ) {
    lines.shift();
  }
  if (lines.length > 0 && /^```\s*$/.test((lines[lines.length - 1] ?? "").trim())) {
    lines.pop();
  }
  return lines.join("\n").trim();
}

const SKETCH_FILENAME_RE = /([A-Za-z0-9_./-]+\.(?:ino|hpp|h|cpp|cc|cxx|c|yaml))\b/i;

function extractTagAttr(attrsRaw: string, keys: readonly string[]): string | null {
  const attrRe = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*"([^"]*)"/g;
  let am: RegExpExecArray | null;
  while ((am = attrRe.exec(attrsRaw)) !== null) {
    const key = (am[1] || "").toLowerCase();
    if (keys.includes(key) && am[2]?.trim()) {
      return am[2].trim();
    }
  }
  return null;
}

function extractTagPathAttr(attrsRaw: string): string | null {
  const raw = extractTagAttr(attrsRaw, ["path", "file", "file_path", "filename"]);
  return raw ? raw.replace(/^\.\//, "") : null;
}

function inferFilenameNearFence(beforeText: string, fenceHeader: string): string | null {
  const headerMatch = SKETCH_FILENAME_RE.exec(fenceHeader);
  if (headerMatch?.[1]) {
    return headerMatch[1].replace(/^\.\//, "");
  }
  const tailLines = beforeText.split(/\r?\n/).slice(-3).reverse();
  for (const rawLine of tailLines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Match lines like "**utils.h**", "### utils.cpp", "`utils.h`:", "File: utils.cpp"
    if (line.length <= 120) {
      const m = SKETCH_FILENAME_RE.exec(line);
      if (m?.[1]) {
        return m[1].replace(/^\.\//, "");
      }
    }
    break;
  }
  return null;
}

export function stripThinkTags(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}

export interface StreamingThinkParser {
  push(chunk: string): { visibleDelta: string; reasoningDelta: string };
  flush(): { visibleDelta: string; reasoningDelta: string };
}

const OPEN_THINK_TAG = "<think>";
const CLOSE_THINK_TAG = "</think>";

function findPartialTagSuffixLength(text: string, tag: string): number {
  const lower = text.toLowerCase();
  const maxCheck = Math.min(tag.length - 1, lower.length);
  for (let len = maxCheck; len >= 1; len--) {
    if (tag.startsWith(lower.slice(-len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Stateful streaming parser that separates `<think>...</think>` blocks from
 * visible response text even when opening or closing tags are split across chunks.
 */
export function createStreamingThinkParser(): StreamingThinkParser {
  let inThink = false;
  let tailBuffer = "";

  return {
    push(chunk: string) {
      if (!chunk) {
        return { visibleDelta: "", reasoningDelta: "" };
      }

      let buf = tailBuffer + chunk;
      tailBuffer = "";
      let visibleDelta = "";
      let reasoningDelta = "";

      while (buf.length > 0) {
        if (!inThink) {
          const openIdx = buf.toLowerCase().indexOf(OPEN_THINK_TAG);
          if (openIdx >= 0) {
            visibleDelta += buf.slice(0, openIdx);
            buf = buf.slice(openIdx + OPEN_THINK_TAG.length);
            inThink = true;
            continue;
          }
          const holdLen = findPartialTagSuffixLength(buf, OPEN_THINK_TAG);
          if (holdLen > 0) {
            visibleDelta += buf.slice(0, buf.length - holdLen);
            tailBuffer = buf.slice(buf.length - holdLen);
          } else {
            visibleDelta += buf;
          }
          break;
        } else {
          const closeIdx = buf.toLowerCase().indexOf(CLOSE_THINK_TAG);
          if (closeIdx >= 0) {
            reasoningDelta += buf.slice(0, closeIdx);
            buf = buf.slice(closeIdx + CLOSE_THINK_TAG.length);
            inThink = false;
            continue;
          }
          const holdLen = findPartialTagSuffixLength(buf, CLOSE_THINK_TAG);
          if (holdLen > 0) {
            reasoningDelta += buf.slice(0, buf.length - holdLen);
            tailBuffer = buf.slice(buf.length - holdLen);
          } else {
            reasoningDelta += buf;
          }
          break;
        }
      }

      return { visibleDelta, reasoningDelta };
    },

    flush() {
      if (!tailBuffer) {
        return { visibleDelta: "", reasoningDelta: "" };
      }
      const leftover = tailBuffer;
      tailBuffer = "";
      return inThink
        ? { visibleDelta: "", reasoningDelta: leftover }
        : { visibleDelta: leftover, reasoningDelta: "" };
    },
  };
}

/**
 * Removes all `<flash_action ...>...</flash_action>` and self-closing `<flash_action ... />`
 * directives (including any extra attributes like `path="..."`) so raw XML never leaks into chat.
 */
export function stripFlashActionXml(raw: string): string {
  return stripThinkTags(raw)
    .replace(/<flash_action\b[^>]*>[\s\S]*?<\/flash_action>/gi, "")
    .replace(/<flash_action\b[^>]*\/?>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseAgentResponse(replyRaw: string, userPrompt: string): ParsedAgentResponse {
  const withoutThink = stripThinkTags(replyRaw);

  const editTagRe = /<flash_action\b([^>]*?type="edit_code"[^>]*?)>([\s\S]*?)<\/flash_action>/gi;
  const proposedFiles: ParsedFileEdit[] = [];
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = editTagRe.exec(withoutThink)) !== null) {
    const attrsRaw = tagMatch[1] || "";
    const candidate = stripOuterFence(tagMatch[2] || "");
    if (!candidate) continue;
    const tagPath = extractTagPathAttr(attrsRaw);
    const existingIdx = tagPath
      ? proposedFiles.findIndex((f) => f.path === tagPath)
      : -1;
    if (existingIdx >= 0) {
      proposedFiles[existingIdx] = { path: tagPath, content: candidate };
    } else {
      proposedFiles.push({ path: tagPath, content: candidate });
    }
  }

  let proposedCode: string | null = null;

  if (proposedFiles.length > 0) {
    const primary =
      proposedFiles.find((f) => f.path === null || /\.ino$/i.test(f.path)) ??
      proposedFiles[0];
    proposedCode = primary?.content ?? null;
  } else {
    const closedFenceRe = /```([^\n]*)\r?\n([\s\S]*?)\r?\n?```/g;
    const namedFences: ParsedFileEdit[] = [];
    let firstFenceCandidate: string | null = null;
    let fMatch: RegExpExecArray | null;
    while ((fMatch = closedFenceRe.exec(withoutThink)) !== null) {
      const fenceHeader = (fMatch[1] || "").trim();
      const body = stripOuterFence(fMatch[2] || "");
      if (!body) continue;
      if (!firstFenceCandidate && /^(?:cpp|c\+\+|c|arduino|ino|hpp|h)?(?:\s|$)/i.test(fenceHeader)) {
        firstFenceCandidate = body;
      }
      const beforeText = withoutThink.slice(0, fMatch.index);
      const inferredPath = inferFilenameNearFence(beforeText, fenceHeader);
      if (inferredPath) {
        const idx = namedFences.findIndex((f) => f.path === inferredPath);
        if (idx >= 0) {
          namedFences[idx] = { path: inferredPath, content: body };
        } else {
          namedFences.push({ path: inferredPath, content: body });
        }
      }
    }

    if (namedFences.length >= 2) {
      proposedFiles.push(...namedFences);
      const primary =
        namedFences.find((f) => f.path && /\.ino$/i.test(f.path)) ?? namedFences[0];
      proposedCode = primary?.content ?? null;
    } else {
      const openFence = !firstFenceCandidate
        ? withoutThink.match(/```(?:cpp|c\+\+|c|arduino|ino)?\s*\r?\n([\s\S]+)$/i)
        : null;
      const rawCandidate = firstFenceCandidate ?? openFence?.[1];

      if (rawCandidate) {
        const candidate = stripOuterFence(rawCandidate);
        const isFullSketch =
          candidate.includes("setup()") ||
          candidate.includes("loop()") ||
          candidate.includes("#include");
        const userAskedCode =
          /\b(?:code|sketch|write|create|give me|blink|program|firmware|example|fix|update|refactor|split)\b/i.test(
            userPrompt
          );
        if (candidate && (isFullSketch || userAskedCode)) {
          proposedCode = candidate;
          proposedFiles.push({
            path: namedFences[0]?.path ?? null,
            content: candidate,
          });
        }
      }
    }
  }

  const userAskedVerify =
    /\b(?:verify|compile|check code|build)\b/i.test(userPrompt) &&
    !/\b(?:don't|do not)\s+(?:verify|compile)\b/i.test(userPrompt);
  const userAskedUpload =
    /\b(?:upload|flash|burn to board)\b/i.test(userPrompt) &&
    !/\b(?:don't|do not)\s+(?:upload|flash)\b/i.test(userPrompt);

  const hasCompile =
    /<flash_action\s+type="(?:compile|verify)"[^>]*\/?>/i.test(withoutThink) || userAskedVerify;
  const hasFlash =
    /<flash_action\s+type="(?:flash|upload)"[^>]*\/?>/i.test(withoutThink) || userAskedUpload;
  const switchBoardTag = /<flash_action\b([^>]*?type="switch_board"[^>]*?)\/?>/i.exec(withoutThink);
  const targetBoardFqbn = switchBoardTag
    ? extractTagAttr(switchBoardTag[1] || "", ["fqbn", "board", "target"])
    : null;

  let summaryText = stripFlashActionXml(withoutThink);

  if (proposedCode || proposedFiles.length > 0) {
    summaryText = summaryText
      .replace(/```[\s\S]*?```/gi, "")
      .replace(/```(?:cpp|c\+\+|c|arduino|ino|hpp|h)?[\s\S]*$/gi, "");
    if (proposedFiles.some((f) => f.path)) {
      summaryText = summaryText
        .split(/\r?\n/)
        .filter(
          (line) =>
            !/^\s*(?:#{1,4}\s*)?(?:\*\*|`)?(?:file:\s*)?[A-Za-z0-9_./-]+\.(?:ino|hpp|h|cpp|cc|cxx|c|yaml)(?:\*\*|`)?\s*:?\s*$/i.test(
              line
            )
        )
        .join("\n");
    }
    summaryText = summaryText.replace(/\n{3,}/g, "\n\n").trim();
  }

  return {
    summaryText,
    proposedCode,
    proposedFiles,
    hasCompile,
    hasFlash,
    targetBoardFqbn,
  };
}

function extractNestedJsonMessage(text: string): string | null {
  const jsonStart = text.search(/[\[{]/);
  if (jsonStart < 0) return null;
  const fragment = text.slice(jsonStart).trim();
  try {
    const parsed: unknown = JSON.parse(fragment);
    const item = Array.isArray(parsed) ? parsed[0] : parsed;
    if (item && typeof item === "object" && "error" in item) {
      const errObj = (item as { error?: unknown }).error;
      if (errObj && typeof errObj === "object" && "message" in errObj) {
        const msg = (errObj as { message?: unknown }).message;
        if (typeof msg === "string" && msg.trim()) return msg.trim();
      }
    }
    if (item && typeof item === "object" && "message" in item) {
      const msg = (item as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    }
  } catch {
    const quotedMatch = fragment.match(/"message"\s*:\s*"([^"]+)"/);
    if (quotedMatch?.[1]) return quotedMatch[1];
  }
  return null;
}

export function formatProviderErrorMessage(
  rawText: string,
  explicitQuota = false
): ParsedProviderError {
  const lower = rawText.toLowerCase();
  const isQuota =
    explicitQuota ||
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("resource_exhausted") ||
    lower.includes("http 429");

  const isConnOrProviderErr =
    isQuota ||
    /^connection to .+ failed:/i.test(rawText) ||
    /^ai provider .+ returned http \d+/i.test(rawText) ||
    /^http\s+\d{3}\s*:/i.test(rawText.trim()) ||
    rawText.startsWith("Flash error communicating with") ||
    rawText.startsWith("Flash encountered an error:") ||
    rawText.includes("Provider API error");

  if (!isConnOrProviderErr) {
    return { isError: false, isQuota: false, title: "", detail: "" };
  }

  const httpMatch = rawText.match(/HTTP\s+(\d{3})/i);
  const extractedJsonMsg = extractNestedJsonMessage(rawText);
  const stripped = rawText
    .replace(/^Flash error communicating with [^:]+:\s*/i, "")
    .replace(/^Flash encountered an error:\s*/i, "")
    .replace(/^HTTP\s+\d{3}\s*:\s*/i, "")
    .replace(/[\[{][\s\S]*$/, "")
    .replace(/:\s*$/, "")
    .trim();

  const detail =
    extractedJsonMsg ||
    (isQuota && (!stripped || /HTTP\s+429/i.test(stripped))
      ? "Rate limit reached on this provider. Retry shortly or switch providers."
      : stripped) ||
    "Provider unavailable. Try another model or retry shortly.";
  const capped = detail.length > 180 ? `${detail.slice(0, 177)}...` : detail;
  const title = isQuota
    ? "Quota limit reached"
    : httpMatch?.[1]
      ? `Provider Error (HTTP ${httpMatch[1]})`
      : "Provider Connection Notice";

  return {
    isError: true,
    isQuota,
    title,
    detail: capped,
  };
}
