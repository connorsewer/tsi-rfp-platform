/**
 * Theme choice (DESIGN.md Themes). The choice is per browser and lives in localStorage;
 * the resolved theme is `data-theme="light" | "dark"` on <html>, which globals.css keys on.
 */
export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "tsi_theme";
export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"];

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === "system" || value === "light" || value === "dark";
}

/**
 * Runs in <head> before first paint, so the page never flashes the wrong theme.
 * Also follows the OS setting live while the choice is "system", and other tabs' choices.
 * Kept dependency-free and wrapped in try/catch: storage can throw in private windows.
 */
export const THEME_SCRIPT = `(function(){var k=${JSON.stringify(THEME_KEY)},d=document.documentElement,m=window.matchMedia("(prefers-color-scheme: dark)");function c(){try{var v=localStorage.getItem(k);return v==="light"||v==="dark"?v:"system"}catch(e){return"system"}}function a(){var v=c();d.setAttribute("data-theme",v==="system"?(m.matches?"dark":"light"):v)}a();try{m.addEventListener("change",a)}catch(e){}window.addEventListener("storage",function(e){if(e.key===k)a()})})();`;

/** Client only. Reads the saved choice; anything unreadable counts as "system". */
export function readThemeChoice(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    return isThemeChoice(v) ? v : "system";
  } catch {
    return "system";
  }
}

/** Client only. Saves the choice and applies it to <html> now. */
export function applyThemeChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the choice still applies for this page view.
  }
  const dark = choice === "dark" || (choice === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
}
