import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { FRESH, forgetTourPlace, markGuideShown, markHintSeen, markTourAt, markTourEnded, markWelcomeShown, markWelcomed, onboardingFor, resetOnboarding, welcomeRetired } from "./onboarding";
import { GUIDE_SINCE, guideSince, hintFor, stageGuideFor } from "./hints";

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
    expect(hintFor("/rfps/abc/drafting/registry", [])).toBeNull();
    expect(hintFor("/today/somewhere", [])).toBeNull();
  });

  it("shows Today's strip once the welcome is answered; until then the welcome card says what Today is for", () => {
    expect(hintFor("/today", [], { welcomed: false })).toBeNull();
    expect(hintFor("/today", [], { welcomed: true })).toMatchObject({ hint: { id: "today", chapter: "today" } });
  });
});

describe("the guidance strip stays until hidden, 14 days at most (D-206)", () => {
  it("stamps the day the first strip showed, once", () => {
    const d = db();
    const first = new Date(Date.UTC(2026, 9, 1, 15));
    markGuideShown(d, "a", first);
    markGuideShown(d, "a", new Date(Date.UTC(2026, 9, 5, 15)));
    const seen = onboardingFor(d, "a").hintsSeen;
    expect(seen.filter((h) => h.startsWith(GUIDE_SINCE))).toHaveLength(1);
    expect(guideSince(seen)?.toISOString()).toBe(first.toISOString());
  });

  it("keeps a strip that was seen, and retires every strip after 14 days", () => {
    const seen = [GUIDE_SINCE + new Date(Date.UTC(2026, 9, 1, 15)).toISOString()];
    expect(hintFor("/content", seen, { now: new Date(Date.UTC(2026, 9, 14, 15)) })).toMatchObject({ hint: { id: "library" } });
    expect(hintFor("/content", seen, { now: new Date(Date.UTC(2026, 9, 15, 15)) })).toBeNull();
    expect(hintFor("/intake", seen, { now: new Date(Date.UTC(2026, 9, 20)) })).toBeNull();
  });

  it("starts fresh after Settings › Show getting started again", () => {
    const d = db();
    markGuideShown(d, "a", new Date(Date.UTC(2026, 0, 1)));
    resetOnboarding(d, "a");
    expect(guideSince(onboardingFor(d, "a").hintsSeen)).toBeNull();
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
