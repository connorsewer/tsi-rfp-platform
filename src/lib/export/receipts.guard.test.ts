import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-572: a receipt taken back must read as never recorded, so every read of `submission_receipts`
 * goes through `lib/export/receipts.ts`, which leaves taken-back receipts out. This fails on any other
 * file in `src` that names the table, in a drizzle call or in SQL text, so a new reader cannot skip it.
 */
const ROOT = join(process.cwd(), "src");

const KEPT: Record<string, string> = {
  "lib/export/receipts.ts": "the one reader",
  "lib/domain/schema.ts": "the table",
  "lib/people/erase.ts": "erasing a person clears their name on every row, taken back or not",
  "lib/ask/eval/fixture.ts": "Ask's recorded fixture writes its rows",
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("receipts are read only through lib/export/receipts.ts (D-572)", () => {
  it("no other file names submission_receipts", () => {
    const named = files(ROOT)
      .map((path) => relative(ROOT, path))
      .filter((rel) => !(rel in KEPT) && readFileSync(join(ROOT, rel), "utf8").includes("submission_receipts"));
    expect(named).toEqual([]);
  });
});
