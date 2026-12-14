import { describe, expect, it } from "vitest";
import { BUDGET_FILE, commentCounts, folderCounts, raisedTo } from "./comment-budget";
import { COMMENTS_LEFT } from "./comment-budget-left";

describe("comment budget (D-617)", () => {
  it("keeps each folder at or under its comment lines", () => {
    const over: string[] = [];
    for (const [folder, count] of commentCounts()) {
      const left = COMMENTS_LEFT[folder] ?? 0;
      if (count > left)
        over.push(
          `Comment lines in ${folder} rose from ${left} to ${count}. Cut comments, or raise its number to ${raisedTo(count)} in src/lib/design/comment-budget-left.ts in this PR with a one-line reason (D-617; this never blocks a bid fix).`,
        );
    }
    expect(over).toEqual([]);
  }, 120_000);

  it("leaves the budget file out, so a reason beside one folder never raises lib/design", () => {
    const counts = folderCounts([
      { path: BUDGET_FILE, text: 'export const L = {\n  "lib/people": 350, // a reason\n};\n' },
      { path: "src/lib/people/a.ts", text: "// a note\nexport const a = 1;\n" },
      { path: "src/lib/people/a.test.ts", text: "// a test note\n" },
    ]);
    expect([...counts]).toEqual([["lib/people", 1]]);
  });

  it("raises to the next multiple of ten", () => {
    expect([raisedTo(331), raisedTo(340), raisedTo(341)]).toEqual([340, 340, 350]);
  });
});
