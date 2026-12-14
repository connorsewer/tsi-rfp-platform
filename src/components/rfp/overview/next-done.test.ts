import { describe, expect, it } from "vitest";
import type { NextItem } from "@/lib/rfp/overview";
import { leadSub, overviewLead } from "./next-done";

describe("leadSub (the Overview lead's sub-line)", () => {
  it("leaves the date out when the act has none of its own, since the header owns the RFP's deadline", () => {
    expect(leadSub({ when: "No deadline", detail: "no owner yet" })).toBe("No owner yet");
    expect(leadSub({ when: "No deadline", detail: null })).toBeNull();
  });

  it("says an act's own date, and past due as Late", () => {
    expect(leadSub({ when: "Fri, Sep 25", detail: "no owner yet" })).toBe("Fri, Sep 25 · no owner yet");
    expect(leadSub({ when: "Late 7 days", detail: "SGI RFP 26-26 · due Oct 22" })).toBe("Late 7 days · SGI RFP 26-26 · due Oct 22");
  });
});

describe("overviewLead (what leads Overview, D-618)", () => {
  const mine = { yours: true, label: "Did this go out?" } as unknown as NextItem;
  const theirs = { yours: false, label: "Check answers" } as unknown as NextItem;
  const next = (items: NextItem[]) => ({ items, more: 0, waiting: null });
  const open = { lines: [], next: null };

  it("leads with the person's own move, the header chip's act, and shows no open-work line", () => {
    expect(overviewLead(next([theirs, mine]), false, open, new Set())).toEqual({ move: mine, lead: null });
  });

  it("without a move of the person's own, open work's next line leads", () => {
    expect(overviewLead(next([theirs]), false, open, new Set())).toEqual({ move: null, lead: { line: null } });
  });

  it("a closed RFP has no move", () => {
    expect(overviewLead(next([mine]), true, null, new Set()).move).toBeNull();
  });
});
