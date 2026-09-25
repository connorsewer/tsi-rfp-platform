import { describe, expect, it } from "vitest";
import { chapter, chaptersFor, parseTour, tourHref, tourResume, TOUR_CHAPTERS, TOUR_STEPS } from "./steps";

describe("tour", () => {
  it("carries the chapter, the step and the RFP from page to page, keeping a step's own query", () => {
    expect(tourHref({ chapter: "flow", step: 0, rfpId: "abc" })).toBe("/today?tour=flow.0.abc");
    const review = TOUR_STEPS.findIndex((s) => s.title === "Review");
    expect(tourHref({ chapter: "flow", step: review, rfpId: "abc" })).toBe(`/rfps/abc/drafting?filter=review&tour=flow.${review}.abc`);
    expect(parseTour(`flow.${review}.abc`)).toEqual({ chapter: "flow", step: review, rfpId: "abc" });
    expect(tourHref({ chapter: "library", step: 1, rfpId: null })).toBe("/content/review?tour=library.1");
  });

  it("still reads a link from before chapters as the first chapter", () => {
    expect(parseTour("3.abc")).toEqual({ chapter: "flow", step: 3, rfpId: "abc" });
  });

  it("ignores anything that isn't a step it has", () => {
    expect(parseTour(null)).toBeNull();
    expect(parseTour("start")).toBeNull();
    expect(parseTour(`${TOUR_STEPS.length}.abc`)).toBeNull();
    expect(parseTour("1.a/b")).toBeNull();
    expect(parseTour("nope.0")).toBeNull();
    // A chapter that walks an RFP needs one; one that doesn't takes none.
    expect(parseTour("flow.0")).toBeNull();
    expect(parseTour("library.0.abc")).toBeNull();
  });

  it("offers each role its chapters, and admin only to a super admin", () => {
    expect(chaptersFor("super_admin").map((c) => c.key)).toEqual(["flow", "practice", "library", "admin"]);
    expect(chaptersFor("writer").map((c) => c.key)).toEqual(["flow", "practice", "library"]);
    expect(chaptersFor("viewer").map((c) => c.key)).toEqual(["flow"]);
  });

  it("never walks practice on the sample RFP: practice starts on purpose, on its own RFP", () => {
    expect(tourResume({ role: "writer", tourAt: null, done: ["flow"], sampleRfp: "abc" })).not.toContain("practice");
  });

  it("picks up where the person left off, else the first chapter they haven't finished", () => {
    expect(tourResume({ role: "writer", tourAt: "library.2", done: [], sampleRfp: "abc" })).toBe("/content/inbox?tour=library.2");
    expect(tourResume({ role: "writer", tourAt: null, done: ["flow"], sampleRfp: "abc" })).toBe("/content?tour=library.0");
    expect(tourResume({ role: "writer", tourAt: null, done: [], sampleRfp: null })).toBe("/content?tour=library.0");
    expect(tourResume({ role: "writer", tourAt: null, done: ["flow", "library"], sampleRfp: "abc" })).toBe("/today?tour=flow.0.abc");
  });

  it("keeps every card short enough to read at a glance", () => {
    for (const c of TOUR_CHAPTERS) for (const s of c.steps) expect(s.body.length, `${c.key}: ${s.title}`).toBeLessThanOrEqual(240);
    expect(chapter("flow")?.steps).toBe(TOUR_STEPS);
  });
});
