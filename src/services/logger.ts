export type LogLevel = "debug" | "info" | "warn" | "error";

const IS_PROD =
  typeof import.meta !== "undefined" &&
  Boolean((import.meta as unknown as { env?: { PROD?: boolean } }).env?.PROD);

function emit(level: LogLevel, scope: string, message: string, detail?: unknown): void {
  if (IS_PROD && (level === "debug" || level === "info")) {
    return;
  }
  const prefix = `[${scope}] ${message}`;
  const writer =
    level === "error"
      ? console.error
      : level === "warn"
        ? console.warn
        : console.info;
  if (detail !== undefined) {
    writer(prefix, detail);
  } else {
    writer(prefix);
  }
}

export const logger = {
  debug: (scope: string, message: string, detail?: unknown) => emit("debug", scope, message, detail),
  info: (scope: string, message: string, detail?: unknown) => emit("info", scope, message, detail),
  warn: (scope: string, message: string, detail?: unknown) => emit("warn", scope, message, detail),
  error: (scope: string, message: string, detail?: unknown) => emit("error", scope, message, detail),
};
