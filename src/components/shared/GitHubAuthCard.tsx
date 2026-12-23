import { Show, createSignal, onMount } from "solid-js";
import { X } from "lucide-solid";
import {
  formatGitHubAccountLabel,
  useGitHubSession,
  importGitHubCliSession,
  loginWithGitHubToken,
  logoutGitHub,
  openGitHubTokenPage,
} from "../../services/githubAuth";
import { getErrorMessage } from "../../services/utils";

export interface GitHubAuthCardProps {
  variant?: "compact" | "full";
  onError?: (message: string) => void;
}

export function GitHubAuthCard(props: GitHubAuthCardProps) {
  const [tokenInput, setTokenInput] = createSignal("");
  const [isBusy, setIsBusy] = createSignal(false);
  const [ghCliReady, setGhCliReady] = createSignal(false);
  const [showCompactLogin, setShowCompactLogin] = createSignal(false);
  const [localError, setLocalError] = createSignal<string | null>(null);

  const session = useGitHubSession();
  const isCompact = () => props.variant === "compact";

  onMount(() => {
    setGhCliReady(false);
  });

  const handleError = (err: unknown) => {
    const msg = getErrorMessage(err);
    setLocalError(msg);
    props.onError?.(msg);
  };

  const handleTokenLogin = () => {
    setLocalError(null);
    setIsBusy(true);
    void loginWithGitHubToken(tokenInput())
      .then(() => {
        setTokenInput("");
        setShowCompactLogin(false);
      })
      .catch(handleError)
      .finally(() => setIsBusy(false));
  };

  const handleCliImport = () => {
    setLocalError(null);
    setIsBusy(true);
    void importGitHubCliSession()
      .then(() => setShowCompactLogin(false))
      .catch(handleError)
      .finally(() => setIsBusy(false));
  };

  const handleLogout = () => {
    setLocalError(null);
    setIsBusy(true);
    void logoutGitHub()
      .catch(handleError)
      .finally(() => setIsBusy(false));
  };

  return (
    <Show
      when={!isCompact()}
      fallback={
        <div class="border-t border-border-subtle px-3 py-1.5 bg-bg-canvas shrink-0 space-y-1.5">
          <Show
            when={session()}
            fallback={
              <Show
                when={showCompactLogin()}
                fallback={
                  <button
                    type="button"
                    onClick={() => setShowCompactLogin(true)}
                    class="w-full flex items-center justify-between text-[11px] text-text-muted hover:text-text-primary cursor-pointer"
                  >
                    <span>Sign in to GitHub</span>
                    <span class="text-accent-text text-[10px]">Connect →</span>
                  </button>
                }
              >
                <div class="space-y-1.5">
                  <div class="flex items-center gap-1">
                    <input
                      type="password"
                      value={tokenInput()}
                      onInput={(e) => setTokenInput(e.currentTarget.value)}
                      placeholder="GitHub token (ghp_...)"
                      class="flex-1 min-w-0 px-2 py-1 rounded bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent text-[10px] text-text-primary placeholder:text-text-placeholder focus:outline-none transition-colors"
                    />
                    <button
                      type="button"
                      disabled={isBusy() || !tokenInput().trim()}
                      onClick={handleTokenLogin}
                      class="px-2 py-1 rounded bg-accent text-accent-fg text-[10px] font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCompactLogin(false)}
                      class="p-1 text-text-muted hover:text-text-primary cursor-pointer"
                    >
                      <X size={11} />
                    </button>
                  </div>
                  <div class="flex items-center justify-between text-[10px]">
                    <button
                      type="button"
                      onClick={() => void openGitHubTokenPage()}
                      class="text-accent-text hover:underline cursor-pointer"
                    >
                      Create token →
                    </button>
                    <Show when={ghCliReady()}>
                      <button
                        type="button"
                        disabled={isBusy()}
                        onClick={handleCliImport}
                        class="text-text-secondary hover:text-text-primary cursor-pointer"
                      >
                        Use gh CLI
                      </button>
                    </Show>
                  </div>
                </div>
              </Show>
            }
          >
            {(sess) => (
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="w-1.5 h-1.5 rounded-full bg-[#10B981] shrink-0" />
                  <span class="truncate text-text-secondary" title={formatGitHubAccountLabel(sess())}>
                    @{sess().login}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  class="text-[10px] text-text-muted hover:text-text-primary cursor-pointer shrink-0"
                >
                  Sign out
                </button>
              </div>
            )}
          </Show>
        </div>
      }
    >
      <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex flex-col gap-0.5">
            <span class="font-medium text-text-primary">GitHub Account</span>
            <span class="text-[11px] text-text-muted">
              {session()
                ? formatGitHubAccountLabel(session())
                : "Sign in for seamless HTTPS push, pull, and branch publishing"}
            </span>
          </div>
          <Show when={session()}>
            <button
              type="button"
              disabled={isBusy()}
              onClick={handleLogout}
              class="px-2.5 py-1 rounded-md bg-bg-hover hover:bg-border-strong text-[11px] text-text-primary cursor-pointer shrink-0"
            >
              Sign Out
            </button>
          </Show>
        </div>

        <Show when={!session()}>
          <div class="flex items-center gap-1.5">
            <input
              type="password"
              value={tokenInput()}
              onInput={(e) => setTokenInput(e.currentTarget.value)}
              placeholder="Paste GitHub token (ghp_...)"
              class="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none transition-colors"
            />
            <button
              type="button"
              disabled={isBusy() || !tokenInput().trim()}
              onClick={handleTokenLogin}
              class="px-2.5 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg text-[11px] font-semibold disabled:opacity-40 cursor-pointer shrink-0"
            >
              Sign In
            </button>
          </div>

          <div class="flex items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => void openGitHubTokenPage()}
              class="text-accent-text hover:underline cursor-pointer"
            >
              Create token on GitHub →
            </button>
            <Show when={ghCliReady()}>
              <button
                type="button"
                disabled={isBusy()}
                onClick={handleCliImport}
                class="px-2 py-1 rounded bg-bg-hover hover:bg-border-strong text-text-primary text-[10px] font-medium cursor-pointer"
              >
                Import from gh CLI
              </button>
            </Show>
          </div>
        </Show>

        <Show when={localError()}>
          <div class="text-[11px] text-[#FCA5A5]">{localError()}</div>
        </Show>
      </div>
    </Show>
  );
}
