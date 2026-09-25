import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

/**
 * Audit 3 CS3-22: a link or button styled as a link carries the shared focus ring, so a keyboard
 * user can see where they are. TextLink has it built in; a hand-styled one names it. "Styled as
 * a link" means text-link or an underline (hover:underline included).
 */
describe("link focus", () => {
  it("gives every link-styled anchor or button a focus ring", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .filter((file) => !file.includes(join("components", "ui")))
      .flatMap((file) => {
        const text = readFileSync(file, "utf8");
        return [...text.matchAll(/className="([^"]*\b(?:text-link|underline)\b[^"]*)"/g)]
          .filter((m) => !/focus-visible|focus-ring/.test(m[1]))
          .filter((m) => /^<(Link|a|button)\b/.test(text.slice(text.lastIndexOf("<", m.index))))
          .map((m) => `${file.slice(src.length + 1)}: ${m[1]}`);
      });
    expect(offenders).toEqual([]);
  });
});
