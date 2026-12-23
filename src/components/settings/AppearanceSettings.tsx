import { Component, For } from "solid-js";
import { useTheme, type ThemeMode } from "../../services/theme";
import { setAutoSaveEnabled, useAutoSave } from "../../services/autoSave";

const THEME_OPTIONS: { id: ThemeMode; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "system", label: "System" },
];

export const AppearanceSettings: Component = () => {
  const { themeMode, setThemeMode } = useTheme();
  const autoSaveEnabled = useAutoSave();

  return (
    <>
      <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <span class="font-medium text-text-primary">Theme</span>
          <span class="text-[11px] text-text-muted">Workspace appearance</span>
        </div>

        <div
          role="radiogroup"
          aria-label="Theme preference"
          class="inline-flex items-center p-0.5 rounded-lg bg-bg-surface border border-border-subtle shrink-0"
        >
          <For each={THEME_OPTIONS}>
            {(opt) => {
              const active = () => themeMode() === opt.id;
              return (
                <button
                  type="button"
                  role="radio"
                  aria-checked={active()}
                  onClick={() => setThemeMode(opt.id)}
                  class={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    active()
                      ? "bg-bg-hover text-accent-text shadow-sm"
                      : "text-text-muted hover:text-text-primary"
                  }`}
                >
                  {opt.label}
                </button>
              );
            }}
          </For>
        </div>
      </div>

      <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <span class="font-medium text-text-primary">Auto Save</span>
          <span class="text-[11px] text-text-muted">
            Save modified files automatically after 800ms
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={autoSaveEnabled()}
          onClick={() => setAutoSaveEnabled(!autoSaveEnabled())}
          class={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-150 ease-in-out cursor-pointer focus-visible:outline-none ${
            autoSaveEnabled() ? "bg-accent" : "bg-border-strong"
          }`}
        >
          <span
            class={`pointer-events-none inline-block h-4 w-4 transform rounded-full shadow-sm transition duration-150 ease-in-out ${
              autoSaveEnabled() ? "translate-x-4 bg-accent-fg" : "translate-x-0 bg-white"
            }`}
          />
        </button>
      </div>
    </>
  );
};
