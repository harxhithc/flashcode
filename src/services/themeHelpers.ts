export type ThemeMode = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

export const DEFAULT_THEME_MODE: ThemeMode = "dark";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "dark" || value === "light" || value === "system";
}

export function parseThemeMode(raw: string | null | undefined): ThemeMode {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return isThemeMode(normalized) ? normalized : DEFAULT_THEME_MODE;
}

export function resolveThemeMode(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  return mode;
}

export function getMonacoThemeName(resolved: ResolvedTheme): "flashcode-dark" | "flashcode-light" {
  return resolved === "light" ? "flashcode-light" : "flashcode-dark";
}
