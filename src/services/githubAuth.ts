import { createSignal } from "solid-js";
import { SETTINGS_KEYS, getJsonSetting, setJsonSetting, setStringSetting } from "./settingsStore.ts";
import { isTauri } from "./utils.ts";
import { invokeCommand } from "./ipc.ts";
import { logger } from "./logger.ts";

export const GITHUB_CREATE_TOKEN_URL =
  "https://github.com/settings/tokens/new?scopes=repo,read:user&description=FlashCode%20IDE";

export interface GitHubUserSession {
  authenticated: boolean;
  login: string;
  name?: string | null | undefined;
  avatarUrl?: string | null | undefined;
  htmlUrl?: string | null | undefined;
  authMethod: string;
}

export function isGitHubUserSession(val: unknown): val is GitHubUserSession {
  if (typeof val !== "object" || val === null) return false;
  const v = val as Record<string, unknown>;
  return (
    v.authenticated === true &&
    typeof v.login === "string" &&
    v.login.length > 0 &&
    typeof v.authMethod === "string"
  );
}

function loadCachedSession(): GitHubUserSession | null {
  const cached = getJsonSetting<GitHubUserSession | null>(
    SETTINGS_KEYS.GITHUB_SESSION,
    (v): v is GitHubUserSession | null => v === null || isGitHubUserSession(v),
    null
  );
  return cached;
}

function persistCachedSession(session: GitHubUserSession | null): void {
  if (!session) {
    setStringSetting(SETTINGS_KEYS.GITHUB_SESSION, null);
  } else {
    setJsonSetting(SETTINGS_KEYS.GITHUB_SESSION, session);
  }
}

const [githubSession, setGithubSession] = createSignal<GitHubUserSession | null>(
  loadCachedSession()
);

export function useGitHubSession() {
  return githubSession;
}

export function formatGitHubAccountLabel(session: GitHubUserSession | null): string {
  if (!session || !session.authenticated) return "Not signed in";
  return session.name ? `${session.name} (@${session.login})` : `@${session.login}`;
}

export async function refreshGitHubSession(): Promise<GitHubUserSession | null> {
  if (!isTauri()) {
    return githubSession();
  }
  try {
    const session = await invokeCommand<GitHubUserSession | null>("github_get_session");
    setGithubSession(session ?? null);
    persistCachedSession(session ?? null);
    return session ?? null;
  } catch (err: unknown) {
    logger.warn("github", "refresh session failed", err);
    return githubSession();
  }
}

export async function loginWithGitHubToken(token: string): Promise<GitHubUserSession> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error("Please enter a GitHub Personal Access Token.");
  }
  if (!isTauri()) {
    throw new Error("GitHub sign-in requires the FlashCode Desktop (Tauri) runtime.");
  }
  const session = await invokeCommand<GitHubUserSession>("github_login_with_token", {
    token: trimmed,
    authMethod: "pat",
  });
  setGithubSession(session);
  persistCachedSession(session);
  return session;
}

export async function importGitHubCliSession(): Promise<GitHubUserSession> {
  if (!isTauri()) {
    throw new Error("GitHub CLI import requires the FlashCode Desktop (Tauri) runtime.");
  }
  const session = await invokeCommand<GitHubUserSession>("github_import_gh_cli");
  setGithubSession(session);
  persistCachedSession(session);
  return session;
}

export async function logoutGitHub(): Promise<void> {
  if (isTauri()) {
    await invokeCommand<void>("github_logout");
  }
  setGithubSession(null);
  persistCachedSession(null);
}

export async function openGitHubTokenPage(): Promise<void> {
  if (isTauri()) {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(GITHUB_CREATE_TOKEN_URL);
      return;
    } catch (err: unknown) {
      logger.warn("github", "open token page failed, falling back to window.open", err);
    }
  }
  if (typeof window !== "undefined") {
    window.open(GITHUB_CREATE_TOKEN_URL, "_blank", "noopener,noreferrer");
  }
}
