import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { DAY_MS } from "./day";

const SRC = join(process.cwd(), "src");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });

describe("one day in milliseconds", () => {
  it("is DAY_MS from lib/time/day.ts, never written out again", () => {
    expect(DAY_MS).toBe(24 * 60 * 60 * 1000);
    const written = files(SRC)
      .filter((p) => !p.endsWith(join("lib", "time", "day.ts")))
      .flatMap((p) =>
        readFileSync(p, "utf8")
          .split("\n")
          .flatMap((line, i) => (/\b86_?400_?000\b|\b24 \* 60 \* 60 \* 1000\b/.test(line) ? [`${relative(SRC, p)}:${i + 1}`] : [])),
      );
    expect(written, "Import DAY_MS from @/lib/time/day instead").toEqual([]);
  });
});
