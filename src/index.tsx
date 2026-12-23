/* @refresh reload */
import { ErrorBoundary } from "solid-js";
import { render } from "solid-js/web";
import "./App.css";
import App from "./App";
import { getErrorMessage } from "./services/errors.ts";
import { markPerf } from "./services/perfTrace.ts";
import { initTheme } from "./services/theme";

markPerf("ui.mount");
initTheme();

if (import.meta.env.VITE_E2E_WDIO === "1") {
  void import("@wdio/tauri-plugin");
  void Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]).then(
    ([core, event]) => {
      (window as unknown as Record<string, unknown>).__FLASHCODE_E2E__ = { core, event };
    }
  );
}

const root = document.getElementById("root") as HTMLElement;
if (root) {
  root.innerHTML = "";
  render(
    () => (
      <ErrorBoundary
        fallback={(err, reset) => (
          <div class="h-dvh w-full bg-bg-canvas text-text-primary flex items-center justify-center p-6 font-sans">
            <div class="max-w-md w-full rounded-xl bg-bg-surface border border-border-subtle p-5 space-y-3 shadow-2xl">
              <h1 class="text-sm font-semibold text-text-primary">FlashCode failed to render</h1>
              <p class="text-xs text-text-secondary font-mono break-words">
                {getErrorMessage(err)}
              </p>
              <button
                type="button"
                onClick={() => reset()}
                class="px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium cursor-pointer"
              >
                Reload workspace
              </button>
            </div>
          </div>
        )}
      >
        <App />
      </ErrorBoundary>
    ),
    root
  );
}
