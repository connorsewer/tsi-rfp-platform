import { describe, expect, it } from "vitest";
import { parseTour, tourHref, TOUR_STEPS } from "./steps";

describe("tour", () => {
  it("carries the step and the sample RFP from page to page, keeping a step's own query", () => {
    expect(tourHref(0, "abc")).toBe("/today?tour=0.abc");
    const review = TOUR_STEPS.findIndex((s) => s.title === "Review");
    expect(tourHref(review, "abc")).toBe(`/rfps/abc/drafting?filter=review&tour=${review}.abc`);
    expect(parseTour(`${review}.abc`)).toEqual({ step: review, rfpId: "abc" });
  });

  it("ignores anything that isn't a step it has", () => {
    expect(parseTour(null)).toBeNull();
    expect(parseTour("start")).toBeNull();
    expect(parseTour(`${TOUR_STEPS.length}.abc`)).toBeNull();
    expect(parseTour("1.a/b")).toBeNull();
  });
});
