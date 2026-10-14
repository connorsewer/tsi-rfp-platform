import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { FRESH, forgetTourPlace, markHintSeen, markTourAt, markTourEnded, markWelcomeShown, markWelcomed, onboardingFor, resetOnboarding, welcomeRetired } from "./onboarding";
import { hintFor, stageGuideFor } from "./hints";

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
    markHintSeen(d, "a", "library");
    expect(hintFor("/content", onboardingFor(d, "a").hintsSeen)).toBeNull();
    expect(hintFor("/content/review", onboardingFor(d, "a").hintsSeen)).toMatchObject({ hint: { id: "library-review" }, rfpId: null });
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

  it("shows no hint inside an RFP, and offers that view's tour card instead (D-198)", () => {
    expect(hintFor("/rfps/abc/plan", [])).toBeNull();
    expect(hintFor("/rfps/abc/drafting", [])).toBeNull();
    expect(stageGuideFor("/rfps/abc/plan")).toMatchObject({ chapter: "flow", step: 7 });
    expect(stageGuideFor("/rfps/abc/drafting/registry")).toMatchObject({ id: "draft" });
    expect(stageGuideFor("/rfps/abc/overview")).toBeNull();
  });
});

describe("the welcome retires on its own (rule 17)", () => {
  it("after it has been shown on three days, once a day counted", () => {
    const d = db();
    const day = (n: number) => new Date(Date.UTC(2026, 9, 10 + n, 15));
    markWelcomeShown(d, "nikki.parker", day(0));
    markWelcomeShown(d, "nikki.parker", day(0));
    markWelcomeShown(d, "nikki.parker", day(1));
    expect(welcomeRetired(d, "nikki.parker", onboardingFor(d, "nikki.parker"))).toBe(false);
    markWelcomeShown(d, "nikki.parker", day(2));
    expect(welcomeRetired(d, "nikki.parker", onboardingFor(d, "nikki.parker"))).toBe(true);
    expect(onboardingFor(d, "nikki.parker").welcomed).toBe(false);
  });

  it("after the person's first recorded act, not after signing in", () => {
    const d = db();
    recordEvent(d, { correlation_id: "a", event_type: "account.signed_in", actor_type: "user", actor_id: "nikki.parker" });
    expect(welcomeRetired(d, "nikki.parker", FRESH)).toBe(false);
    recordEvent(d, { correlation_id: "b", event_type: "bid_decision.recorded", actor_type: "user", actor_id: "nikki.parker" });
    expect(welcomeRetired(d, "nikki.parker", FRESH)).toBe(true);
    expect(welcomeRetired(d, "dani.smathers", FRESH)).toBe(false);
  });
});
