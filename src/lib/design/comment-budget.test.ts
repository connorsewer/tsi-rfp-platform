import { describe, expect, it } from "vitest";
import { commentCounts } from "./comment-budget";
import { COMMENTS_LEFT } from "./comment-budget-left";

describe("comment budget (D-617)", () => {
  it("keeps each folder at or under its comment lines", () => {
    const over: string[] = [];
    for (const [folder, count] of commentCounts()) {
      const left = COMMENTS_LEFT[folder] ?? 0;
      if (count > left)
        over.push(
          `Comment lines in ${folder} rose from ${left} to ${count}. Cut comments, or raise its number in src/lib/design/comment-budget-left.ts in this PR with a one-line reason (D-617; this never blocks a bid fix).`,
        );
    }
    expect(over).toEqual([]);
  }, 120_000);
});
