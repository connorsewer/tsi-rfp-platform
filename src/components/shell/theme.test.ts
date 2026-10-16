import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EDGE_COLOR, THEME_SCRIPT } from "./theme";

/** oklch → sRGB hex, enough to check the hex copies the theme-color tag uses. */
function hex(l: number, c: number, h: number): string {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return "#" + rgb.map((x) => Math.round(Math.min(1, Math.max(0, x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)) * 255).toString(16).padStart(2, "0")).join("");
}

const css = readFileSync("src/app/globals.css", "utf8");
const dark = css.indexOf(':root[data-theme="dark"] {');
function token(name: string, theme: "light" | "dark"): string {
  const from = theme === "dark" ? dark : 0;
  const m = new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(css.slice(from, theme === "light" ? dark : undefined));
  if (!m) throw new Error(`no --${name} for ${theme}`);
  return hex(Number(m[1]), Number(m[2]), Number(m[3]));
}

describe("browser bar colours (D-230)", () => {
  it("copy the surface (phone) and canvas (wide) tokens in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      // --surface is --gray-0 in both themes.
      expect(EDGE_COLOR[theme].narrow).toBe(theme === "light" ? "#ffffff" : token("gray-0", "dark"));
      expect(EDGE_COLOR[theme].wide).toBe(token("canvas", theme));
    }
  });

  it("the head script carries them and follows the theme and the 1,024 px shell switch", () => {
    expect(THEME_SCRIPT).toContain(JSON.stringify(EDGE_COLOR));
    expect(THEME_SCRIPT).toContain('meta[name="theme-color"]');
    expect(THEME_SCRIPT).toContain("(min-width: 64rem)");
  });
});
