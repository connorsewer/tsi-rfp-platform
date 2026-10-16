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
 * The browser's own bars (theme-color) take the colour of the window's top edge, so they read as part of the page:
 * the work panel's surface on a phone, where it runs edge to edge, and the canvas from 1,024 px up, where the panel
 * is inset (D-230). A page on the canvas at every width (sign-in, a review link) marks <html> data-edge-canvas. Hex copies of --surface and --canvas in globals.css, since a meta tag can't read a token.
 */
export const EDGE_COLOR = { light: { narrow: "#ffffff", wide: "#f1f4f7" }, dark: { narrow: "#12161c", wide: "#090b0f" } } as const;

/**
 * Runs in <head> before first paint, so the page never flashes the wrong theme.
 * Also follows the OS setting live while the choice is "system", and other tabs' choices.
 * Keeps the theme-color tag in step with the resolved theme and the window's width (EDGE_COLOR).
 * Kept dependency-free and wrapped in try/catch: storage can throw in private windows.
 */
export const THEME_SCRIPT = `(function(){var k=${JSON.stringify(THEME_KEY)},e=${JSON.stringify(EDGE_COLOR)},d=document.documentElement,m=window.matchMedia("(prefers-color-scheme: dark)"),w=window.matchMedia("(min-width: 64rem)"),t;function c(){try{var v=localStorage.getItem(k);return v==="light"||v==="dark"?v:"system"}catch(e){return"system"}}function a(){var v=c();v=v==="system"?(m.matches?"dark":"light"):v;d.setAttribute("data-theme",v);try{if(!t){t=document.querySelector('meta[name="theme-color"]')||document.createElement("meta");t.setAttribute("name","theme-color");if(!t.parentNode)document.head.appendChild(t)}t.setAttribute("content",e[v][w.matches||d.hasAttribute("data-edge-canvas")?"wide":"narrow"])}catch(x){}}a();try{m.addEventListener("change",a);w.addEventListener("change",a);new MutationObserver(function(){var v=d.getAttribute("data-theme");if(t&&(v==="light"||v==="dark"))t.setAttribute("content",e[v][w.matches||d.hasAttribute("data-edge-canvas")?"wide":"narrow"])}).observe(d,{attributes:true,attributeFilter:["data-theme"]})}catch(x){}window.addEventListener("storage",function(e){if(e.key===k)a()})})();`;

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
