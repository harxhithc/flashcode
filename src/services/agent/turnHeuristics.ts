// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

export function userExplicitlyRequestedExplanation(userGoal: string): boolean {
  const rawHeaderIdx = userGoal.indexOf("## 1. Exact Diagnostics");
  const rawUserPortion = (rawHeaderIdx >= 0 ? userGoal.slice(0, rawHeaderIdx) : userGoal).trim();
  return /\b(explain|why|what caused|walk me through|describe|summarize|tell me what|how does)\b/i.test(
    rawUserPortion
  );
}

const CONVERSATIONAL_GREETING_RE =
  /^(?:hi|hello|hey|hiya|yo|sup|good\s+(?:morning|afternoon|evening)|how\s+are\s+you(?:\s+doing)?|who\s+are\s+you|what\s+can\s+you\s+do|thanks?(?:\s+a\s+lot)?|thank\s+you(?:\s+so\s+much)?|ping|test)(?:[\s,!?.]+(?:flash|there|bro|man|mate|assistant))?[\s!?.]*$/i;

/**
 * Identifies pure conversational greetings / small-talk turns that do not
 * reference the workspace, compiler diagnostics, attachments, or tools.
 * Skipping heavy workspace tool schemas on these turns cuts prompt tokens from
 * ~1,600+ down to ~50 so local models respond in seconds instead of minutes.
 */
export function isConversationalTurn(
  userGoal: string,
  opts?: {
    hasAttachments?: boolean;
    hasImages?: boolean;
    hasToolHistory?: boolean;
  }
): boolean {
  if (opts?.hasAttachments || opts?.hasImages || opts?.hasToolHistory) {
    return false;
  }
  const trimmed = userGoal.trim();
  if (!trimmed || trimmed.length > 80) {
    return false;
  }
  if (
    trimmed.includes("## 1. Exact Diagnostics") ||
    trimmed.includes("## 2. Failing Source Range")
  ) {
    return false;
  }
  if (CONVERSATIONAL_GREETING_RE.test(trimmed)) {
    return true;
  }
  return false;
}

export function buildConversationalSystemPrompt(): string {
  return "You are Flash, FlashCode IDE's embedded systems assistant. Reply briefly.";
}

const CONCEPTUAL_FILE_OR_SYMBOL_RE =
  /(?:[a-zA-Z0-9_.-]+\.(?:ino|cpp|cc|cxx|c|h|hpp|hh|hxx|json|md|txt|yaml|yml)\b|(?:^|\s)\.?\/[a-zA-Z0-9_.-]+|\b[a-zA-Z_]\w*::[a-zA-Z_]\w*)/i;
const CONCEPTUAL_ACTION_INTENT_RE =
  /\b(?:fix|edit|patch|modify|change|update|rewrite|refactor|implement|add|remove|delete|create|write|build|compile|verify|upload|flash|reset|install|library|search|find|read|inspect|open|check\s+my|my\s+(?:code|sketch|file|project|workspace|loop|setup|pin)|this\s+(?:code|sketch|file|error)|in\s+(?:the\s+)?(?:sketch|workspace|project|file)|sketch|workspace|compiler|diagnostic|serial\s+monitor)\b/i;
const CONCEPTUAL_QUESTION_LEAD_RE =
  /^(?:what(?:'s|\s+is|\s+are|\s+does)?|how(?:\s+does|\s+do|\s+to|\s+is|\s+are)?|why(?:\s+is|\s+are|\s+does|\s+do)?|when\s+(?:should|to|is)|which\s+(?:is|are)|explain|describe|define|compare|difference\s+between|tell\s+me\s+(?:about|how|what|why))\b/i;

/**
 * Identifies pure conceptual embedded systems Q&A turns (e.g. "what is I2C pull-up
 * resistor value?", "explain PWM") that require no workspace inspection, file edits,
 * diagnostics, or tool schemas.
 */
export function isConceptualQuestion(
  userGoal: string,
  opts?: {
    hasAttachments?: boolean;
    hasImages?: boolean;
    hasToolHistory?: boolean;
  }
): boolean {
  if (opts?.hasAttachments || opts?.hasImages || opts?.hasToolHistory) {
    return false;
  }
  const trimmed = userGoal.trim();
  if (!trimmed || trimmed.length > 400) {
    return false;
  }
  if (isConversationalTurn(trimmed, opts)) {
    return false;
  }
  if (
    trimmed.includes("## 1. Exact Diagnostics") ||
    trimmed.includes("## 2. Failing Source Range") ||
    /\b(?:error|warning):\s/i.test(trimmed)
  ) {
    return false;
  }
  if (CONCEPTUAL_FILE_OR_SYMBOL_RE.test(trimmed)) {
    return false;
  }
  if (CONCEPTUAL_ACTION_INTENT_RE.test(trimmed)) {
    return false;
  }
  return CONCEPTUAL_QUESTION_LEAD_RE.test(trimmed) || trimmed.endsWith("?");
}

export function buildConceptualSystemPrompt(): string {
  return "You are Flash, FlashCode IDE's embedded systems assistant. Answer the user's conceptual question clearly and concisely without calling tools. If they want you to inspect, edit, or compile sketch files, ask them to specify the file or edit action.";
}
