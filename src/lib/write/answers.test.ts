import { describe, expect, it } from "vitest";
import { filterOf, sectionOf } from "./answers";

describe("answer list helpers", () => {
  it("groups by the first label segment", () => {
    expect(sectionOf("4.01")).toBe("Section 4");
    expect(sectionOf("B12.3")).toBe("Section B12");
    expect(sectionOf("Intro")).toBe("Other");
    expect(sectionOf(null)).toBe("Other");
  });

  it("files each row under one state filter", () => {
    expect(filterOf({ status: null, mine: false })).toBe("todraft");
    expect(filterOf({ status: "not_started", mine: false })).toBe("todraft");
    expect(filterOf({ status: "needs_domain_review", mine: false })).toBe("review");
    expect(filterOf({ status: "approved", mine: false })).toBe("approved");
    expect(filterOf({ status: "final", mine: false })).toBe("approved");
  });
});
