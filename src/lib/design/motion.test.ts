import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md Motion (design audit B11): one easing family, the ease-out and ease-in tokens. No
 * other curve in a component, so a spring can't come back.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("motion", () => {
  it("has no easing curve but the tokens' own (Web Animations calls spell ease-out out)", () => {
    const TOKENS = new Set(["0.2,0,0,1", "0.4,0,1,1"]);
    const offenders = files.flatMap(({ file, text }) =>
      [...text.matchAll(/cubic-bezier\(([^)]*)\)/g)].filter((m) => !TOKENS.has(m[1].replace(/\s/g, ""))).map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });
});
