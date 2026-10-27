import { describe, expect, it } from "vitest";
import { isMyMove } from "./acts";

describe("isMyMove", () => {
  it("is the person's act that waits on nobody else", () => {
    expect(isMyMove({ mine: true, group: "overdue" })).toBe(true);
    expect(isMyMove({ mine: true, group: "anytime" })).toBe(true);
  });

  it("is never a team act the person can see but isn't on (a writer not on the RFP)", () => {
    expect(isMyMove({ mine: false, group: "overdue" })).toBe(false);
    expect(isMyMove({ group: "due_today" })).toBe(false);
  });

  it("is never an act waiting on someone else", () => {
    expect(isMyMove({ mine: true, group: "waiting" })).toBe(false);
  });
});
