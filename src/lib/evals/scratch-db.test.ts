import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inScratchDb } from "./scratch-db";

/** Where the evals that eval:ci runs case after case live. A one-off script opens one database and exits. */
const EVAL_CODE = ["src/lib/evals", "src/lib/ask/eval", "scripts/eval-ci.ts"];
/** The only other place an eval opens a database, and the test that proves scoreScenario closes it. */
const CLOSED_ELSEWHERE: Record<string, string> = { "src/lib/ask/eval/run.ts": "src/lib/ask/eval/score.test.ts" };

const files = (p: string): string[] => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((f) => files(path.join(p, f))) : /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) ? [p] : []);

describe("an eval's database is always closed", () => {
  it("opens every eval database through inScratchDb", () => {
    const open = EVAL_CODE.flatMap(files)
      .filter((f) => f !== "src/lib/evals/scratch-db.ts" && !CLOSED_ELSEWHERE[f])
      .filter((f) => /\bopenDb\(/.test(fs.readFileSync(f, "utf8")));
    expect(open, "Open an eval's database with inScratchDb (src/lib/evals/scratch-db.ts), which closes it when the case ends. An unclosed in-memory database is freed late, and eval:ci once lost its runner to them.").toEqual([]);
  });

  it("keeps a test beside each exemption that proves its database is closed", () => {
    for (const [file, test] of Object.entries(CLOSED_ELSEWHERE)) expect(fs.readFileSync(test, "utf8"), `${file} is exempt because ${test} checks its databases close`).toMatch(/\$client\.open\)\)\.toEqual/);
  });

  it("closes the database when the work throws", async () => {
    let kept: { $client: { open: boolean } } | null = null;
    await expect(
      inScratchDb((db) => {
        kept = db as never;
        throw new Error("the case failed");
      }),
    ).rejects.toThrow("the case failed");
    expect(kept!.$client.open).toBe(false);
  });
});
