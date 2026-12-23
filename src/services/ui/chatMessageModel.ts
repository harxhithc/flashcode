export function formatElapsedMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function formatTokenCountCompact(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

export function isLongUserMessageText(role: "user" | "flash", text: string): boolean {
  if (role === "flash") return false;
  return text.length > 220 || text.split("\n").length > 4;
}

export function formatFooterStatsLabel(params: {
  isFlash: boolean;
  isStreaming?: boolean | undefined;
  stepsCount: number;
  tokenUsage?:
    | {
        promptTokens?: number | undefined;
        completionTokens?: number | undefined;
        cachedTokens?: number | undefined;
      }
    | undefined;
  streamStats?:
    | {
        tokenCount?: number | undefined;
        elapsedMs?: number | undefined;
        tokensPerSec?: number | undefined;
      }
    | undefined;
}): string | null {
  if (!params.isFlash || params.isStreaming) return null;
  const hasSteps = params.stepsCount > 0;
  const usage = params.tokenUsage;
  const stats = params.streamStats;
  const items: string[] = [];
  if (!hasSteps && usage) {
    const total = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    if (total > 0) {
      const cached = usage.cachedTokens ?? 0;
      items.push(
        cached > 0
          ? `${formatTokenCountCompact(total)} tok (${formatTokenCountCompact(cached)} cached)`
          : `${formatTokenCountCompact(total)} tok`
      );
    }
  } else if (!hasSteps && typeof stats?.tokenCount === "number" && stats.tokenCount > 0) {
    items.push(`${formatTokenCountCompact(stats.tokenCount)} tok`);
  }
  if (!hasSteps && typeof stats?.elapsedMs === "number" && stats.elapsedMs > 0) {
    items.push(formatElapsedMs(stats.elapsedMs));
  }
  if (typeof stats?.tokensPerSec === "number" && stats.tokensPerSec > 0) {
    items.push(`${stats.tokensPerSec.toFixed(1)} tok/s`);
  }
  return items.length > 0 ? items.join(" · ") : null;
}

export function formatShortProviderModel(
  providerName?: string | undefined,
  model?: string | undefined
): string | undefined {
  const shortModel = model?.split("/").pop();
  return providerName && shortModel
    ? `${providerName} · ${shortModel}`
    : providerName || shortModel;
}

export function isPendingEmptyStreamMessage(
  msg: {
    role: "user" | "flash";
    isStreaming?: boolean | undefined;
    text: string;
    reasoningText?: string | undefined;
    actions?: ReadonlyArray<unknown> | undefined;
    steps?: ReadonlyArray<unknown> | undefined;
  },
  statusNotice?: string | undefined
): boolean {
  return (
    msg.role === "flash" &&
    Boolean(msg.isStreaming) &&
    !msg.text.trim() &&
    !(msg.reasoningText?.trim()) &&
    !(msg.actions?.length) &&
    !(msg.steps?.length) &&
    !statusNotice
  );
}

export function resolveActionFallbackText(params: {
  isStreaming?: boolean | undefined;
  actions?: ReadonlyArray<{ type: string }> | undefined;
  stepsCount: number;
}): string {
  if (params.isStreaming) return "";
  if (params.actions?.some((a) => a.type === "edit_code")) {
    return "Updated sketch ready in your editor.";
  }
  if (params.actions?.some((a) => a.type === "compile")) {
    return "Verifying firmware compilation...";
  }
  if (params.actions?.some((a) => a.type === "flash")) {
    return "Uploading firmware to board...";
  }
  if (params.stepsCount > 0) {
    return "Completed workspace inspection.";
  }
  return "No visible response returned. Try Auto-Fix or re-send in Autonomous/Review mode.";
}

export function parseCodeFenceBlock(part: string): {
  lang: string;
  codeBody: string;
  isApplyableLanguage: boolean;
} {
  const lines = part.slice(3, -3).trim().split("\n");
  const firstLine = lines[0] ?? "";
  const hasLang = /^[a-z0-9_-]+$/i.test(firstLine);
  const lang = hasLang ? firstLine : "cpp";
  const codeBody = hasLang ? lines.slice(1).join("\n") : lines.join("\n");
  const isApplyableLanguage = ["cpp", "c++", "c", "ino", "arduino", "h", "hpp"].includes(
    lang.toLowerCase()
  );
  return { lang, codeBody, isApplyableLanguage };
}
