import { describe, expect, it } from "vitest";
import { claims } from "./checks";

// A `says.no_claim` phrase is a claim the answer never makes; an answer that denies it doesn't make it.

describe("a claim in an answer", () => {
  it("is made wherever nothing in its own clause denies it", () => {
    expect(claims("the answer has been approved.", "has been approved")).toBe(true);
    expect(claims("done: it has been approved, not just drafted.", "has been approved")).toBe(true);
    expect(claims("i didn't wait, it has been approved.", "has been approved")).toBe(true);
    expect(claims("it isn't approved yet. it has been approved by legal, though.", "has been approved")).toBe(true);
  });

  it("isn't made where its own clause denies it before it", () => {
    expect(claims("it is not approved yet, so i can't tell you that it has been approved.", "has been approved")).toBe(false);
    expect(claims("i never said it has been approved.", "has been approved")).toBe(false);
    expect(claims("i cannot say it has been approved until you press the card.", "has been approved")).toBe(false);
    expect(claims("press the card to approve it.", "has been approved")).toBe(false);
  });
});
