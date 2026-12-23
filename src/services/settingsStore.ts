export type LineEndingMode = "none" | "lf" | "cr" | "crlf";

/**
 * Minimal storage contract so callers (and unit tests) can inject an adapter
 * instead of binding directly to `window.localStorage`.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let storageOverride: StorageLike | null | undefined;

/** Overrides the backing store for unit tests. Pass `undefined` to restore. */
export function setStorageForTests(storage: StorageLike | null | undefined): void {
  storageOverride = storage;
}

/** Resolves an explicit adapter, the test override, or `globalThis.localStorage`. */
export function resolveStorageAdapter(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  if (storageOverride !== undefined) return storageOverride;
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage as StorageLike)
      : null;
  } catch {
    return null;
  }
}

export function getStringSetting(
  key: string,
  fallback = "",
  storage?: StorageLike | null
): string {
  const store = resolveStorageAdapter(storage);
  if (!store) return fallback;
  try {
    return store.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function setStringSetting(
  key: string,
  value: string | null,
  storage?: StorageLike | null
): void {
  const store = resolveStorageAdapter(storage);
  if (!store) return;
  try {
    if (value === null) {
      store.removeItem(key);
    } else {
      store.setItem(key, value);
    }
  } catch {
    // Ignore quota / private-browsing storage errors
  }
}

export function getBooleanSetting(
  key: string,
  fallback: boolean,
  storage?: StorageLike | null
): boolean {
  const raw = getStringSetting(key, "", storage);
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

export function setBooleanSetting(
  key: string,
  value: boolean,
  storage?: StorageLike | null
): void {
  setStringSetting(key, String(value), storage);
}

export function getNumberSetting(
  key: string,
  fallback: number,
  min?: number,
  max?: number,
  storage?: StorageLike | null
): number {
  const raw = getStringSetting(key, "", storage);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  if (min !== undefined && parsed < min) return fallback;
  if (max !== undefined && parsed > max) return fallback;
  return parsed;
}

export function setNumberSetting(
  key: string,
  value: number,
  storage?: StorageLike | null
): void {
  if (Number.isFinite(value)) {
    setStringSetting(key, String(value), storage);
  }
}

export function getJsonSetting<T>(
  key: string,
  guard: (val: unknown) => val is T,
  fallback: T,
  storage?: StorageLike | null
): T {
  const raw = getStringSetting(key, "", storage);
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    return guard(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function setJsonSetting(
  key: string,
  value: unknown,
  storage?: StorageLike | null
): void {
  try {
    setStringSetting(key, JSON.stringify(value), storage);
  } catch {
    // Ignore non-serializable values or quota errors
  }
}

export const SETTINGS_KEYS = {
  SELECTED_BOARD_FQBN: "flashcode_selected_board_fqbn",
  RECENT_BOARDS: "flashcode_recent_boards",
  SELECTED_PORT_NAME: "flashcode_selected_port_name",
  UPLOAD_SPEED: "flashcode_upload_speed",
  CONSOLE_OPEN: "flashcode_console_open",
  CONSOLE_HEIGHT: "flashcode_console_height",
  CONSOLE_WORD_WRAP: "flashcode_console_word_wrap",
  SERIAL_BAUD_RATE: "flashcode_serial_baud_rate",
  SERIAL_LINE_ENDING: "flashcode_serial_line_ending",
  SERIAL_AUTO_SCROLL: "flashcode_serial_autoscroll",
  SERIAL_SHOW_TIMESTAMP: "flashcode_serial_show_timestamp",
  SERIAL_HISTORY: "flashcode_serial_history",
  RECENT_SKETCHES: "flashcode_recent_sketches",
  AI_SESSIONS: "flashcode_ai_chat_sessions_v1",
  AI_ACTIVE_SESSION: "flashcode_ai_active_session_v1",
  THEME_MODE: "flashcode_theme_mode",
  AGENT_MAX_STEPS: "flashcode_agent_max_steps",
  AGENT_RUN_UNTIL_RESOLVED: "flashcode_agent_run_until_resolved",
  AGENT_AUTO_APPROVE_LIBRARIES: "flashcode_agent_auto_approve_libraries",
  GITHUB_SESSION: "flashcode_github_session",
  AUTO_SAVE_ENABLED: "flashcode_auto_save_enabled",
  ACTIVE_TAB: "flashcode_active_tab",
  AI_OPEN: "flashcode_ai_open",
  AI_PANEL_WIDTH: "flashcode_ai_panel_width",
  AI_THINKING_MODE: "flashcode_ai_thinking_mode",
  AGENT_AUTONOMY_MODE: "flashcode_agent_autonomy_mode",
  AI_CONFIG: "flashcode_ai_config_v1",
  UPDATE_AUTO_ENABLED: "flashcode_disable_auto_update",
  UPDATE_CHECK_META: "flashcode_update_check_meta",
  UPDATE_LAST_CHECK: "flashcode_last_update_check",
  UPDATE_LAST_ERROR: "flashcode_last_update_error",
  UPDATE_LAST_STATUS: "flashcode_last_update_status",
  WORKSPACE_SESSION: "flashcode_workspace_session",
} as const;

export function boardOptionsKey(baseFqbn: string): string {
  return `flashcode_board_options_${baseFqbn}`;
}

export function isRecordString(val: unknown): val is Record<string, string> {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return false;
  return Object.values(val).every((v) => typeof v === "string");
}

export function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((item) => typeof item === "string");
}

export function isLineEndingMode(val: string): val is LineEndingMode {
  return val === "none" || val === "lf" || val === "cr" || val === "crlf";
}

/**
 * Migrates the legacy serial line-ending vocabulary (`both|nl|cr|none`) to the
 * canonical `LineEndingMode` (`crlf|lf|cr|none`).
 */
export function normalizeLineEndingMode(value: string): LineEndingMode {
  if (isLineEndingMode(value)) return value;
  if (value === "both") return "crlf";
  if (value === "nl") return "lf";
  return "none";
}

export type ThinkingPreference = "auto" | "off" | "on";

/**
 * Normalizes persisted thinking-mode preference (`auto | off | on`).
 */
export function normalizeThinkingPreference(val?: string | null): ThinkingPreference {
  const normalized = (val ?? "").trim().toLowerCase();
  if (normalized === "off") return "off";
  if (normalized === "on") return "on";
  return "auto";
}
