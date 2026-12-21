import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent, recordEvents } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { clearFixturePeople } from "@/test/people";
import { calibration, draftSurvival, finalSurvival, measureAll, measureRfp, personIds, survival } from "./measures";
import { questionOverlap, SAME_QUESTION_SHARE, words } from "@/lib/text/question-pairs";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { eq } from "drizzle-orm";

type EventIn = Parameters<typeof recordEvent>[1];

function seeded() {
  const db = openDb(":memory:");
  clearFixturePeople(db);
  db.insert(S.people).values({ person_id: "nikki.parker", name: "Nikki Parker" }).run();
  db.insert(S.people).values({ person_id: "neil.reforsado", name: "Neil Reforsado" }).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor" }).returning().get();
  const ev = (at: string, event_type: string, actor_id: string, actor_type: "user" | "system" | "agent" = "user"): EventIn =>
    ({ correlation_id: "c", rfp_id: rfp.rfp_id, event_type, actor_type, actor_id, event_at: at }) as EventIn;
  const requirement = (text: string) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: text, normalized_requirement: text, category: "general" }).returning().get();
  const version = (requirement_id: string, version: number, response_text: string, status: "drafted" | "approved", ai_run_id: string | null) =>
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id, version, response_text, status, ai_run_id }).run();
  return { db, rfp, ev, requirement, version };
}

describe("D-450 day-one cases", () => {
  it("draft survival compares the FIRST AI version with the approved text, not the last AI redraft", () => {
    const { db, rfp, requirement, version } = seeded();
    const q = requirement("Describe your skip tracing process.");
    version(q.requirement_id, 1, "alpha beta gamma delta", "drafted", "run-1"); // first AI draft
    version(q.requirement_id, 2, "epsilon zeta eta theta", "drafted", "run-2"); // Ask redraft
    version(q.requirement_id, 3, "epsilon zeta eta theta iota", "drafted", "run-3"); // Ask redraft again
    version(q.requirement_id, 4, "alpha epsilon zeta eta theta iota", "drafted", null); // a person's edit
    version(q.requirement_id, 5, "alpha epsilon zeta eta theta iota", "approved", null);
    // Against the last AI version this would read 5 of 5. Against the first, people kept 1 word of 4.
    expect(draftSurvival(db, rfp.rfp_id)).toEqual([{ requirement_id: q.requirement_id, origin: "ai_first", share: 0.25 }]);
  });

  it("a bulk removal of 50 rows is 50 fixes but one touch window; a system step adds neither", () => {
    const { db, rfp, ev } = seeded();
    recordEvent(db, ev("2026-10-27T19:20:00.000Z", "package_item.captured", "nikki.parker"));
    recordEvents(db, Array.from({ length: 50 }, () => ev("2026-10-27T19:20:01.000Z", "requirement.removed", "nikki.parker")));
    // An extraction step in the same window, and a module that calls itself a user: neither is a person.
    recordEvent(db, ev("2026-10-27T19:21:00.000Z", "extraction.run_started", "extract.run", "system"));
    recordEvent(db, ev("2026-10-27T19:21:30.000Z", "requirement.edited", "extract.run", "system"));
    const m = measureRfp(db, rfp, personIds(db));
    expect(m.fixes).toBe(50);
    expect(m.touch_minutes).toBe(5);
    expect(m.people).toBe(1);
  });

  it("an extract.run event alone adds no touch time and no fix", () => {
    const { db, rfp, ev } = seeded();
    recordEvent(db, ev("2026-10-27T19:21:30.000Z", "requirement.edited", "extract.run", "system"));
    const m = measureRfp(db, rfp, personIds(db));
    expect(m.fixes).toBe(0);
    expect(m.touch_minutes).toBe(0);
    expect(measureAll(db)).toEqual([]);
  });
});

describe("the measures", () => {
  it("count the days from the first package file and the fixes per 100 requirements", () => {
    const { db, rfp, ev, requirement } = seeded();
    for (let i = 0; i < 4; i++) requirement(`Question ${i}`);
    recordEvents(db, [
      ev("2026-10-01T12:00:00.000Z", "package_item.captured", "nikki.parker"),
      ev("2026-10-01T12:30:00.000Z", "requirement.edited", "nikki.parker"),
      ev("2026-10-02T12:00:00.000Z", "response_item.drafted", "drafting", "system"),
      ev("2026-10-05T12:00:00.000Z", "requirements.confirmed", "neil.reforsado"),
      ev("2026-10-06T00:00:00.000Z", "response_item.drafted", "drafting", "system"),
      ev("2026-10-08T12:00:00.000Z", "proposal.downloaded", "nikki.parker"),
    ]);
    const m = measureRfp(db, rfp, personIds(db));
    expect(m.days).toEqual({ list_confirmed: 4, first_draft: 1, last_draft: 4.5, first_approval: null, last_download: 7, receipt: null });
    expect(m.requirements).toBe(4);
    expect(m.fixes_per_100).toBe(25);
    expect(m.touch_minutes).toBe(20); // Nikki in three windows, Neil in one
    expect(m.people).toBe(2);
  });

  it("count an answer first written by hand apart from the AI ones", () => {
    const { db, rfp, requirement, version } = seeded();
    const a = requirement("A");
    version(a.requirement_id, 1, "written by a person", "drafted", null);
    version(a.requirement_id, 2, "written by a model", "drafted", "run-1");
    version(a.requirement_id, 3, "written by a model", "approved", null);
    const b = requirement("B");
    version(b.requirement_id, 1, "not approved yet", "drafted", "run-2");
    expect(draftSurvival(db, rfp.rfp_id)).toEqual([{ requirement_id: a.requirement_id, origin: "hand_first", share: 1 }]);
    const m = measureRfp(db, rfp, personIds(db));
    expect(m.survival).toEqual({ ai_first: 0, hand_first: 1, ai_first_mean: null });
  });

  it("survival counts words as a multiset and ignores order and case", () => {
    expect(words("The the, THE cat")).toEqual(new Map([["the", 3], ["cat", 1]]));
    expect(survival("the the cat", "Cat the")).toBeCloseTo(2 / 3);
    expect(survival("", "anything")).toBeNull();
  });

  it("calibration puts the recommendation, the decision and the counted outcome side by side", () => {
    const { db, rfp } = seeded();
    expect(calibration(db)).toEqual([]);
    db.insert(S.bid_decisions)
      .values({ rfp_id: rfp.rfp_id, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", rationale: "fit", system_recommendation: "no_pursue", override_flag: true, next_action: "plan" })
      .run();
    expect(calibration(db)).toEqual([{ rfp_id: rfp.rfp_id, rfp_name: "Harbor County", recommended: null, decided: "pursue", overridden: true, outcome: null }]);
  });
});

describe("D-595 baseline: the first draft against the final the team sent", () => {
  it("pairs each question with its sent piece and reads both ways, Word work included", () => {
    const { db, rfp, requirement, version } = seeded();
    const q = requirement("Describe your skip tracing process.");
    const other = requirement("How do you handle complaints from patients?");
    version(q.requirement_id, 1, "alpha beta gamma delta", "drafted", "run-1");
    version(other.requirement_id, 1, "one two", "drafted", null); // written by hand: not a first AI draft
    const sent = (question: string, answer_text: string, ordinal: number) =>
      db.insert(S.shipped_answers).values({ rfp_id: rfp.rfp_id, bid_key: "Harbor", buyer: "Harbor", shipped_on: "2026-12-01", kind: "question", question, answer_text, piece_hash: `h${ordinal}`, source_file: "final.docx", ordinal }).run();
    sent("1.2 Describe your skip tracing process", "alpha beta epsilon zeta eta theta iota kappa", 1);
    sent("How do you handle complaints from patients?", "one two three", 2);
    sent("Describe your payment plans.", "anything", 3);
    // Never approved in Signet, so D-450's survival sees nothing; the final still does.
    expect(draftSurvival(db, rfp.rfp_id)).toEqual([]);
    expect(finalSurvival(db, rfp.rfp_id)).toEqual([{ requirement_id: q.requirement_id, kept: 0.5, covered: 0.25 }]);
    expect(measureRfp(db, rfp, personIds(db)).final).toEqual({ paired: 1, kept_mean: 0.5, covered_mean: 0.25 });
  });

  it("a sent piece pairs with the closest question once, never by chance, and never with a removed question", () => {
    const { db, rfp, requirement, version } = seeded();
    const exact = requirement("Describe your skip tracing process.");
    const near = requirement("Describe your skip tracing process for patients who moved.");
    const removed = requirement("Describe your skip tracing process.");
    db.update(S.requirements).set({ status: REMOVED_STATUS }).where(eq(S.requirements.requirement_id, removed.requirement_id)).run();
    for (const r of [exact, near, removed]) version(r.requirement_id, 1, "alpha beta", "drafted", "run-1");
    const sent = (question: string, ordinal: number) =>
      db.insert(S.shipped_answers).values({ rfp_id: rfp.rfp_id, bid_key: "Harbor", buyer: "Harbor", shipped_on: "2026-12-01", kind: "question", question, answer_text: "alpha beta", piece_hash: `h${ordinal}`, source_file: "final.docx", ordinal }).run();
    sent("Describe your skip tracing process", 1);
    sent("Skip tracing", 2); // a short piece inside both questions: not the same question as either
    expect(finalSurvival(db, rfp.rfp_id).map((p) => p.requirement_id)).toEqual([exact.requirement_id]);
    expect(questionOverlap("Skip tracing", "Describe your skip tracing process for patients who moved.")).toBeLessThan(SAME_QUESTION_SHARE);
    expect(questionOverlap("", "anything")).toBe(0);
  });
});
