import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Audit 2 CS-02: text sizes come from the type scale in globals.css (text-meta, text-table, …).
 * A hand-typed size of 11 px or more has a token; only the 9 and 10 px micro labels stay literal.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("type scale", () => {
  it("has no hand-typed text size that the scale covers", () => {
    const offenders = sources(join(process.cwd(), "src")).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/text-\[(\d+)px\]/g)].filter((m) => Number(m[1]) >= 11).map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });
});
