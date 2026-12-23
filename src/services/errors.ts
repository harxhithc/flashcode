/**
 * Canonical error normalization for the FlashCode client.
 *
 * Rust commands return serialized `AppError` values (`{ code, message }`). The
 * transport layer (IPC and HTTP preview) may surface those as strings, objects,
 * or native `Error` instances. Everything funnels through `parseAppError` so
 * callers can rely on a single typed shape.
 */

export interface ParsedAppError {
  code?: string;
  message: string;
}

export function parseAppError(err: unknown): ParsedAppError {
  if (typeof err === "string") {
    try {
      const parsed: unknown = JSON.parse(err);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "code" in parsed &&
        "message" in parsed &&
        typeof (parsed as { code: unknown }).code === "string" &&
        typeof (parsed as { message: unknown }).message === "string"
      ) {
        return {
          code: (parsed as { code: string }).code,
          message: (parsed as { message: string }).message,
        };
      }
    } catch {
      // Plain error string
    }
    return { message: err };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  if (typeof err === "object" && err !== null) {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === "string") {
      return typeof rec.code === "string"
        ? { code: rec.code, message: rec.message }
        : { message: rec.message };
    }
  }
  return { message: String(err ?? "Unknown error") };
}

export function getErrorMessage(err: unknown): string {
  return parseAppError(err).message;
}
