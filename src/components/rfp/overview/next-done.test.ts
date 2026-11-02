import { describe, expect, it } from "vitest";
import { leadSub } from "./next-done";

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
