import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No style follows a checked or indeterminate state through `:has()`. Chrome restyles the whole page for such a rule on
 * every tick of any box on it, even where no element carries the class: about 0.2 s a tick on a Requirements list of
 * 750 rows (PECO). A parent that looks different when its box is ticked takes that from the component's own state instead.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("checked state through :has()", () => {
  it("is in no class and no stylesheet", () => {
    const CHECKED_HAS = [
      // Tailwind: has-data-checked:, has-aria-checked:, has-checked:, has-indeterminate:, has-data-[checked]:,
      // has-aria-[checked=true]:, has-data-[state=checked]:, has-[:checked]: and the like.
      /\bhas-(?:data-|aria-)?(?:checked|indeterminate|\[[^\]\s]*(?:checked|indeterminate)[^\]\s]*\])/g,
      // CSS: :has(...checked...) or :has(...indeterminate...)
      /:has\([^)]*(?:checked|indeterminate)/g,
    ];
    const offenders = files.flatMap(({ file, text }) => CHECKED_HAS.flatMap((re) => [...text.matchAll(re)].map((m) => `${file}: ${m[0]}`)));
    expect(offenders).toEqual([]);
  });
});
