/**
 * Deep IPC & transport seam.
 *
 * This module is the single place that knows how to talk to the Tauri runtime.
 * Services depend on this seam instead of importing `@tauri-apps/api/*` directly,
 * which keeps them importable by the Node native test runner (where the Tauri
 * packages are unavailable) via the injectable `IpcAdapter`.
 */

import { parseAppError } from "./errors.ts";

export class AppClientError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "AppClientError";
    if (code !== undefined) {
      this.code = code;
    }
  }
}

export interface IpcAdapter {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
  emit?(event: string, payload?: unknown): Promise<void>;
}

let injectedAdapter: IpcAdapter | null = null;

export function setIpcAdapterForTests(adapter: IpcAdapter | null): void {
  injectedAdapter = adapter;
}

export const isTauri = (): boolean => {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
};

/** Reads the current desktop window label from the `?window=` query parameter. */
export function getCurrentWindowLabel(): string {
  try {
    if (typeof window !== "undefined") {
      const winParam = new URLSearchParams(window.location.search).get("window");
      if (winParam) return winParam;
    }
  } catch {
    // Non-browser or malformed location
  }
  return "main";
}

async function resolveAdapter(): Promise<IpcAdapter> {
  if (injectedAdapter) return injectedAdapter;
  const [{ invoke }, { listen, emit }] = await Promise.all([
    import("@tauri-apps/api/core"),
    import("@tauri-apps/api/event"),
  ]);
  return {
    invoke: <T>(command: string, args?: Record<string, unknown>) => invoke<T>(command, args),
    listen: async <T>(event: string, handler: (payload: T) => void) => {
      const unlisten = await listen<T>(event, (e) => handler(e.payload));
      return unlisten;
    },
    emit: (event: string, payload?: unknown) => emit(event, payload),
  };
}

export async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  try {
    const adapter = await resolveAdapter();
    return await adapter.invoke<T>(command, args);
  } catch (err: unknown) {
    if (err instanceof AppClientError) throw err;
    const parsed = parseAppError(err);
    throw new AppClientError(parsed.message, parsed.code);
  }
}

export async function listenEvent<T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  const adapter = await resolveAdapter();
  return adapter.listen<T>(event, handler);
}

export async function emitEvent(event: string, payload?: unknown): Promise<void> {
  const adapter = await resolveAdapter();
  if (adapter.emit) {
    await adapter.emit(event, payload);
  }
}
