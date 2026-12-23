import { createMemo, createSignal } from "solid-js";
import { SETTINGS_KEYS, getStringSetting, setStringSetting } from "./settingsStore.ts";
import {
  type ResolvedTheme,
  type ThemeMode,
  getMonacoThemeName,
  parseThemeMode,
  resolveThemeMode,
} from "./themeHelpers.ts";

export type { ResolvedTheme, ThemeMode };
export { getMonacoThemeName };

const MEDIA_QUERY = "(prefers-color-scheme: dark)";

function readSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia(MEDIA_QUERY).matches;
}

const [themeMode, setThemeModeSignal] = createSignal<ThemeMode>(
  parseThemeMode(getStringSetting(SETTINGS_KEYS.THEME_MODE))
);
const [systemPrefersDark, setSystemPrefersDark] = createSignal<boolean>(readSystemPrefersDark());

const resolvedTheme = createMemo<ResolvedTheme>(() =>
  resolveThemeMode(themeMode(), systemPrefersDark())
);

let initialized = false;
let mediaQueryList: MediaQueryList | null = null;
let mediaListener: ((event: MediaQueryListEvent) => void) | null = null;

export function applyThemeToDocument(
  resolved: ResolvedTheme,
  skipTransitionSuppression = false
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!skipTransitionSuppression) {
    root.classList.add("theme-switching");
  }
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  if (!skipTransitionSuppression) {
    void root.offsetHeight;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        root.classList.remove("theme-switching");
      });
    } else {
      root.classList.remove("theme-switching");
    }
  }
}

export function initTheme(): () => void {
  const initialMode = parseThemeMode(getStringSetting(SETTINGS_KEYS.THEME_MODE));
  setThemeModeSignal(initialMode);
  const prefersDark = readSystemPrefersDark();
  setSystemPrefersDark(prefersDark);
  applyThemeToDocument(resolveThemeMode(initialMode, prefersDark), true);

  if (!initialized && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mediaQueryList = window.matchMedia(MEDIA_QUERY);
    mediaListener = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
      applyThemeToDocument(resolveThemeMode(themeMode(), event.matches));
    };

    if (typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", mediaListener);
    } else if (typeof mediaQueryList.addListener === "function") {
      mediaQueryList.addListener(mediaListener);
    }
    initialized = true;
  }

  return () => {
    if (mediaQueryList && mediaListener) {
      if (typeof mediaQueryList.removeEventListener === "function") {
        mediaQueryList.removeEventListener("change", mediaListener);
      } else if (typeof mediaQueryList.removeListener === "function") {
        mediaQueryList.removeListener(mediaListener);
      }
      mediaQueryList = null;
      mediaListener = null;
      initialized = false;
    }
  };
}

export function setThemeMode(mode: ThemeMode): void {
  setThemeModeSignal(mode);
  setStringSetting(SETTINGS_KEYS.THEME_MODE, mode);
  applyThemeToDocument(resolveThemeMode(mode, systemPrefersDark()));
}

export function useTheme() {
  return {
    themeMode,
    resolvedTheme,
    setThemeMode,
  };
}
