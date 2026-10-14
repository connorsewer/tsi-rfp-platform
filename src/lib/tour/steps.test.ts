import { describe, expect, it } from "vitest";
import { chapter, chaptersFor, parseTour, stepStart, tourHref, tourResume, TOUR_CHAPTERS, TOUR_STEPS } from "./steps";
import { HELP_TOPICS } from "./help";
import { PAGE_HINTS, STAGE_GUIDES } from "./hints";
import { GUIDE_PLACES, GUIDE_STAGES } from "./guide";

describe("tour", () => {
  it("carries the chapter, the step and the RFP from page to page, keeping a step's own query", () => {
    expect(tourHref({ chapter: "basics", step: 0, rfpId: "abc" })).toBe("/today?tour=basics.0.abc");
    expect(tourHref({ chapter: "flow", step: 0, rfpId: "abc" })).toBe("/rfps/abc/decision?tour=flow.0.abc");
    const review = TOUR_STEPS.findIndex((s) => s.title === "Review");
    expect(tourHref({ chapter: "flow", step: review, rfpId: "abc" })).toBe(`/rfps/abc/review/approve?tour=flow.${review}.abc`);
    expect(parseTour(`flow.${review}.abc`)).toEqual({ chapter: "flow", step: review, rfpId: "abc" });
    expect(tourHref({ chapter: "library", step: 2, rfpId: null })).toBe("/content/review?tour=library.2");
    expect(tourHref({ chapter: "insights", step: 1, rfpId: null })).toBe("/insights?view=library&tour=insights.1");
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

  it("offers every chapter to everyone but practice, which needs someone who can act", () => {
    const all = TOUR_CHAPTERS.map((c) => c.key);
    expect(chaptersFor("super_admin").map((c) => c.key)).toEqual(all);
    expect(chaptersFor("writer").map((c) => c.key)).toEqual(all);
    expect(chaptersFor("viewer").map((c) => c.key)).toEqual(all.filter((k) => k !== "practice"));
    expect(all.slice(0, 2)).toEqual(["basics", "flow"]);
  });

  it("opens one step of a chapter, and only a step it has", () => {
    expect(stepStart("flow", 4, "abc")).toBe("/rfps/abc/requirements?tour=flow.4.abc");
    expect(stepStart("flow", 4, null)).toBeNull();
    expect(stepStart("people", 2, null)).toBe("/people?tour=people.2");
    expect(stepStart("people", 9, null)).toBeNull();
  });

  it("never walks practice on the sample RFP: practice starts on purpose, on its own RFP", () => {
    expect(tourResume({ role: "writer", tourAt: null, done: ["flow"], sampleRfp: "abc" })).not.toContain("practice");
  });

  it("picks up where the person left off, else the first chapter they haven't finished", () => {
    expect(tourResume({ role: "writer", tourAt: "library.3", done: [], sampleRfp: "abc" })).toBe("/content/inbox?tour=library.3");
    expect(tourResume({ role: "writer", tourAt: null, done: [], sampleRfp: "abc" })).toBe("/today?tour=basics.0.abc");
    expect(tourResume({ role: "writer", tourAt: null, done: ["basics"], sampleRfp: "abc" })).toBe("/rfps/abc/decision?tour=flow.0.abc");
    // With no RFP to walk, the chapters that need one wait.
    expect(tourResume({ role: "writer", tourAt: null, done: [], sampleRfp: null })).toBe("/today?tour=today.0");
  });

  it("keeps every card short enough to read at a glance", () => {
    for (const c of TOUR_CHAPTERS) for (const s of c.steps) expect(s.body.length, `${c.key}: ${s.title}`).toBeLessThanOrEqual(240);
    expect(chapter("flow")?.steps).toBe(TOUR_STEPS);
  });

  it("points every hint, guide link and help link at a card that exists", () => {
    for (const h of [...PAGE_HINTS, ...STAGE_GUIDES]) expect(chapter(h.chapter)?.steps[h.step], h.id).toBeDefined();
    for (const s of GUIDE_STAGES) expect(chapter(s.show.chapter)?.steps[s.show.step], s.key).toBeDefined();
    for (const p of GUIDE_PLACES) expect(chapter(p.chapter), p.label).toBeDefined();
    for (const t of HELP_TOPICS) {
      const m = /chapter=([a-z]+)(?:&step=(\d+))?/.exec(t.href);
      if (m) expect(chapter(m[1])?.steps[Number(m[2] ?? 0)], t.id).toBeDefined();
    }
  });

  it("names the act that moves each stage on, on the card for it", () => {
    const next = (title: string) => TOUR_STEPS.find((s) => s.title === title)?.next;
    expect(next("Decision")).toMatch(/Record pursue/);
    expect(next("Plan & assign")).toMatch(/Confirm tier and plan/);
    expect(next("Final QA")).toMatch(/Sign off final QA/);
    expect(next("Submit")).toMatch(/Record receipt/);
  });
});
