import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No style reaches down from an ancestor through `:has()`. For a rule like `body:has(X) Y`, `.group:has(X) *` (Tailwind
 * `group-has-*`, `peer-has-*`) or `table:not(:has(th)) td`, Chrome restyles the whole subtree under every element that
 * could be the ancestor, on every change to the page: each key typed into Ask, each tick of a box. On a long
 * Requirements list that made typing a question in Ask lag behind the keys.
 *
 * A `:has()` that styles only the element that carries it (Tailwind `has-[...]:` with no `[&_...]` after it) stays
 * cheap and is allowed. A style that needs an ancestor's state takes it from a data attribute that the component sets
 * (`group-data-*`), or from a ProseMirror decoration for editor content.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
/** Comments may name a banned rule to explain why it is gone. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: code(readFileSync(path, "utf8")) }));

/** Measured and found cheap: the `:has()` here matches only inside one small panel, or applies only in print. */
const ALLOWED = new Map<string, RegExp>([
  ["components/library/detail/panels.tsx", /^has-data-editing:\[&_\[data-edited\]\]/],
  ["components/go-no-go/summary-document.tsx", /:has\(/],
]);

const BANNED = [
  // Tailwind group or peer variants built on :has().
  /\b(?:group|peer)-(?:not-)?has-[^\s"'`]*/g,
  // A :has() on the page root or body.
  /(?:\bbody|\bhtml|:root)\s*:has\(/g,
  // A negated :has(), which matches nearly every ancestor.
  /:not\(\s*:has\(/g,
  // Tailwind has-...: followed by an arbitrary descendant variant.
  /\bhas-[^\s"'`]*?:\[&_[^\s"'`]*/g,
  // Tailwind arbitrary variant with an ancestor :has(), like [.x:has(...)_&].
  /\[[^\]\s]*:has\([^\]\s]*\)_&[^\s"'`]*/g,
  // Tailwind arbitrary [&:has(...)_X] variant.
  /\[&:has\([^\]\s]*\)_[^\s"'`]*/g,
  // CSS: a :has() with a descendant selector after it.
  /:has\([^(){}]*(?:\([^(){}]*\))?[^(){}]*\)\s+(?![>{,~+]|$)[^\s{,]+/gm,
];

describe(":has() that styles descendants", () => {
  it("is in no class and no stylesheet", () => {
    const offenders = files.flatMap(({ file, text }) =>
      BANNED.flatMap((re) =>
        [...text.matchAll(re)]
          .map((m) => m[0])
          .filter((hit) => !ALLOWED.get(file)?.test(hit))
          .map((hit) => `${file}: ${hit}`),
      ),
    );
    expect(offenders).toEqual([]);
  });
});
