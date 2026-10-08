import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { FRESH, forgetTourPlace, markHintSeen, markTourAt, markTourEnded, markWelcomed, onboardingFor, resetOnboarding } from "./onboarding";
import { hintFor } from "./hints";

const db = () => openDb(":memory:");

describe("getting started, per person", () => {
  it("starts fresh and keeps each person's place apart", () => {
    const d = db();
    expect(onboardingFor(d, "dani.smathers")).toEqual(FRESH);
    markTourAt(d, "dani.smathers", "flow.3.abc");
    expect(onboardingFor(d, "dani.smathers")).toMatchObject({ welcomed: true, tourAt: "flow.3.abc" });
    expect(onboardingFor(d, "nikki.parker")).toEqual(FRESH);
  });

  it("marks a chapter done only when its last card is finished", () => {
    const d = db();
    markTourEnded(d, "a", "flow.3.abc", true);
    expect(onboardingFor(d, "a")).toMatchObject({ tourAt: "flow.3.abc", chaptersDone: [] });
    markTourEnded(d, "a", "flow.12.abc", true);
    expect(onboardingFor(d, "a")).toMatchObject({ tourAt: null, chaptersDone: ["flow"] });
    markTourEnded(d, "a", "flow.12.abc", true);
    expect(onboardingFor(d, "a").chaptersDone).toEqual(["flow"]);
  });

  it("ignores a tour value it can't read", () => {
    const d = db();
    markTourAt(d, "a", "flow.99.abc");
    expect(onboardingFor(d, "a")).toEqual(FRESH);
  });

  it("retires page hints one at a time, and starts over on request", () => {
    const d = db();
    markWelcomed(d, "a");
    markHintSeen(d, "a", "draft");
    expect(hintFor("/rfps/abc/drafting", onboardingFor(d, "a").hintsSeen)).toBeNull();
    expect(hintFor("/rfps/abc/plan", onboardingFor(d, "a").hintsSeen)).toMatchObject({ hint: { id: "plan" }, rfpId: "abc" });
    markTourAt(d, "a", "library.1");
    forgetTourPlace(d, "a");
    expect(onboardingFor(d, "a").tourAt).toBeNull();
    resetOnboarding(d, "a");
    expect(onboardingFor(d, "a")).toEqual(FRESH);
  });

  it("has no hint for a page it doesn't know", () => {
    expect(hintFor("/today", [])).toBeNull();
    expect(hintFor("/rfps/abc/drafting/registry", [])).toBeNull();
  });
});
