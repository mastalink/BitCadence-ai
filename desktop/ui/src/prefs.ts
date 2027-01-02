export type Theme = "system" | "light" | "dark";
export type Tone = "plain" | "expert";
/** Non-sensitive display choices only. Credentials never reach the webview. */
export type Prefs = { theme: Theme; tone: Tone; closeToTray: boolean; openShellPanel: boolean };

export const DEFAULT_PREFS: Prefs = { theme: "system", tone: "plain", closeToTray: false, openShellPanel: true };
const KEY = "bitcadence.desktop.prefs";

type Store = Pick<Storage, "getItem" | "setItem">;

export function loadPrefs(store?: Store): Prefs {
  try {
    const saved = JSON.parse((store ?? localStorage).getItem(KEY) ?? "{}") as Partial<Prefs> | null;
    return {
      theme: saved?.theme === "light" || saved?.theme === "dark" ? saved.theme : "system",
      tone: saved?.tone === "expert" ? "expert" : "plain",
      closeToTray: saved?.closeToTray === true,
      openShellPanel: typeof saved?.openShellPanel === "boolean" ? saved.openShellPanel : true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function hasOpenShellChoice(store?: Store): boolean {
  try {
    const saved = JSON.parse((store ?? localStorage).getItem(KEY) ?? "{}") as Partial<Prefs> | null;
    return typeof saved?.openShellPanel === "boolean";
  } catch {
    return false;
  }
}

export function savePrefs(prefs: Prefs, store?: Store): void {
  try {
    (store ?? localStorage).setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be unavailable; the choice then lasts for this window.
  }
}

export function resolveTheme(theme: Theme, systemDark: boolean): "light" | "dark" {
  return theme === "system" ? (systemDark ? "dark" : "light") : theme;
}

/** Set the theme before the first paint so a dark window never flashes light. */
export function applyStoredTheme(): void {
  document.documentElement.dataset.theme = resolveTheme(
    loadPrefs().theme,
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
}
