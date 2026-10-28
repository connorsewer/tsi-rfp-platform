import { describe, expect, it } from "vitest";
import { entriesLine, noReviewDatesLine } from "./library-view";

const p = { toReview: 76, inReview: 3, unreviewed: 72, stale: 1, approved: 1, top: { size: 78, reviewed: 1 } };

describe("Insights › Library's tile lines", () => {
  it("count reviewed the way Today and To review do, and name it as the top-100 pass", () => {
    expect(entriesLine(p)).toBe("1 of the top 78 reviewed · 76 to review");
  });

  it("name the stale entries when no approved entry has a review date", () => {
    expect(noReviewDatesLine(p)).toBe("No approved entry has a review date yet · 1 stale, in To review");
    expect(noReviewDatesLine({ stale: 0 })).toBe("No approved entry has a review date yet");
  });
});
