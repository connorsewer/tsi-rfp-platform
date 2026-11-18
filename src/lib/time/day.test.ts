import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { sourceFiles } from "@/lib/shell/action-scan";
import { DAY_MS } from "./day";

const SRC = join(process.cwd(), "src");

/** One day in milliseconds, in each way the code has written it out by hand. */
const ONE_DAY = /\b86_?400_?000\b|\b24 \* 60 \* 60 \* 1000\b|\b24 \* 60 \* 60_?000\b|\b24 \* 3_?600_?000\b|\b24 \* 3600 \* 1000\b/;
/** A file's own copy of the constant. */
const OWN_COPY = /\bconst DAY(_MS)? = \d/;

/** The code on a line, without what a comment says. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/\/\/.*$/gm, "");

describe("one day in milliseconds", () => {
  it("is DAY_MS from lib/time/day.ts, never written out again", () => {
    expect(DAY_MS).toBe(24 * 60 * 60 * 1000);
    const written = sourceFiles(SRC)
      .filter((p) => !p.endsWith(join("lib", "time", "day.ts")))
      .flatMap((p) =>
        code(readFileSync(p, "utf8"))
          .split("\n")
          .flatMap((line, i) => (ONE_DAY.test(line) || OWN_COPY.test(line) ? [`${relative(SRC, p)}:${i + 1}`] : [])),
      );
    expect(written, "Import DAY_MS from @/lib/time/day instead").toEqual([]);
  });

  it("reads past a comment that names the number", () => {
    expect(ONE_DAY.test(code("const a = 1; // 86_400_000 a day"))).toBe(false);
    expect(ONE_DAY.test(code("/* 24 * 3_600_000 */ const a = 1;"))).toBe(false);
    expect(ONE_DAY.test(code("const a = 24 * 3_600_000;"))).toBe(true);
  });
});
