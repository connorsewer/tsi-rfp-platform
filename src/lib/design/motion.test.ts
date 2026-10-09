import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md Motion (design audit B11): one easing family, the ease-out and ease-in tokens. No
 * other curve in a component, so a spring can't come back, and no other named easing either
 * (Tailwind's ease-in-out, ease-linear or an arbitrary ease-[…], a Web Animations easing string,
 * a keyword in a CSS transition or animation).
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

describe("motion", () => {
  it("has no easing curve but the tokens' own (Web Animations calls spell ease-out out)", () => {
    const TOKENS = new Set(["0.2,0,0,1", "0.4,0,1,1"]);
    const offenders = files.flatMap(({ file, text }) =>
      [...text.matchAll(/cubic-bezier\(([^)]*)\)/g)].filter((m) => !TOKENS.has(m[1].replace(/\s/g, ""))).map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("names no easing but the tokens; linear only where the motion is constant", () => {
    // A spinner turns, a sweep crosses a line and the spend meter fills at one speed: linear is their curve, and theirs alone.
    const LINEAR = new Set(["components/ui/spinner.tsx", "components/ask/shimmer.tsx", "components/ask/ask-panel.tsx"]);
    const NAMED = [
      /\bease-(linear|in-out|\[[^\]]*\])/g,
      /\beasing:\s*["'`](?!cubic-bezier\()([^"'`]+)["'`]/g,
      /animate-\[[^\]]*_(linear|ease|ease-in-out)[_\]]/g,
      /\b(?:transition|animation)(?:-timing-function)?:[^;{}]*?(?<![\w-])(linear|ease|ease-in-out)(?![\w-])/g,
    ];
    const offenders = files.flatMap(({ file, text }) =>
      NAMED.flatMap((re) => [...text.matchAll(re)])
        .filter((m) => !(LINEAR.has(file) && /linear/.test(m[0])))
        .map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("makes Tailwind's ease-out and ease-in the tokens, not its stock curves", () => {
    const css = files.find((f) => f.file === "app/globals.css")!.text;
    expect(css).toMatch(/--ease-out:\s*cubic-bezier\(0\.2, 0, 0, 1\);/);
    expect(css).toMatch(/--ease-in:\s*cubic-bezier\(0\.4, 0, 1, 1\);/);
  });
});
