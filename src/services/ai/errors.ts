import type { ErrorTranslationResponse } from "../../types/api.ts";
import { invokeCommand } from "../ipc.ts";
import { logger } from "../logger.ts";
import { isTauri, safeFetchJson } from "../utils.ts";

export async function aiTranslateError(
  errorTrace: string,
  codeSnippet: string,
  board: string
): Promise<ErrorTranslationResponse> {
  if (isTauri()) {
    try {
      const res = await invokeCommand<ErrorTranslationResponse>("ai_translate_error", {
        req: { error_trace: errorTrace, code_snippet: codeSnippet, board },
      });
      if (res && res.explanation) return res;
    } catch (err: unknown) {
      logger.warn("ai", "translate error command failed", err);
    }
    return {
      explanation: "Compiler encountered an issue while compiling firmware.",
      suggested_fix: "// Check line numbers and declarations",
    };
  }

  try {
    const res = await fetch("/api/ai/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error_trace: errorTrace,
        code_snippet: codeSnippet,
        board,
      }),
    });
    const data = await safeFetchJson<ErrorTranslationResponse>(res);
    if (data) return data;
  } catch (err: unknown) {
    logger.warn("ai", "preview translate request failed", err);
  }

  return {
    explanation: "Compiler encountered an issue while compiling firmware.",
    suggested_fix: "// Check line numbers and declarations",
  };
}
