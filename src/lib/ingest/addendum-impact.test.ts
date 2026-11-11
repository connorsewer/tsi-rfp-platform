import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import { addendaToCheck, addendumCandidates, addendumIndex, addendumIndexStats, addendumMentionsFor, checkAddendum, closestSentence, impactOf, readAddendumChanges, timeAfter } from "./addendum-impact";

const NIKKI = "nikki.parker";
const EARLY = "2026-09-01T12:00:00.000Z";
const LATE = "2026-09-20T12:00:00.000Z";

function seed(text: string, dates: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "SGI", issuer_name: "SGI", submission_deadline: "2026-10-09T21:00:00.000Z", questions_deadline: "2026-09-25T21:00:00.000Z", ...dates })
    .returning()
    .get();
  const file = (name: string, at: string, body: string) => {
    const item = db
      .insert(S.package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, downloaded_or_captured_at: at, captured_by: NIKKI, storage_reference: name })
      .returning()
      .get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: body, char_count: body.length }).run();
    return item;
  };
  file("RFP.pdf", EARLY, "Question 4.01 asks about MFA. Proposals are due October 9, 2026.");
  const reqs = ["4.01", "4.02", "14.01", "12"].map((l, i) =>
    db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: `q ${l}`, normalized_requirement: l, category: "security", source_label: l, created_at: "2026-09-02T12:00:00.000Z" })
      .returning()
      .get(),
  );
  const approved = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, response_text: "t", status: "approved", owner_approved_by: NIKKI }).returning().get();
  const addendum = file("Addendum 2.pdf", LATE, text);
  return { db, rfp, reqs, approved, addendum };
}

const ADDENDUM =
  "Addendum 2. Question 4.01 now also covers service accounts. The closing date is extended to October 16, 2026 at 2:00 PM CST. " +
  "Questions must be submitted no later than 10/2/2026. Section 4.012 is unchanged.";

describe("impactOf", () => {
  it("finds the questions an addendum names and the dates it moves", () => {
    const { db, rfp, addendum, reqs } = seed(ADDENDUM);
    const impact = impactOf(db, rfp.rfp_id, addendum.package_item_id)!;
    expect(impact.mentions.map((m) => m.label)).toEqual(["4.01"]);
    expect(impact.mentions[0]).toMatchObject({ requirement_id: reqs[0].requirement_id, answer_status: "approved" });
    // The sentence it sits in, not the whole page.
    expect(impact.mentions[0].excerpt).toBe("Question 4.01 now also covers service accounts.");
    expect(impact.drafted).toBe(1);
    expect(impact.dates).toEqual([
      expect.objectContaining({ field: "questions_deadline", proposed: "2026-10-02" }),
      expect.objectContaining({ field: "submission_deadline", proposed: "2026-10-16" }),
    ]);
    expect(impact.dates[1].excerpt).toBe("The closing date is extended to October 16, 2026 at 2:00 PM CST.");
  });

  it("leaves a label alone inside a longer number, and a bare number without a word before it", () => {
    const { db, rfp, addendum } = seed("Section 14.01 and 4.012 change. Page 12 is removed. Item 12 is clarified.");
    expect(impactOf(db, rfp.rfp_id, addendum.package_item_id)!.mentions.map((m) => m.label)).toEqual(["14.01", "12"]);
  });

  it("finds a moved pre-bid meeting and answers date, and doesn't read the answers date as the questions deadline (D-259)", () => {
    const { db, rfp, addendum } = seed(
      "The pre-bid conference is moved to October 1, 2026 at 10:00 AM. Answers to all questions will be posted by October 5, 2026.",
      { pre_bid_datetime: "2026-09-28T15:00:00.000Z" },
    );
    const impact = impactOf(db, rfp.rfp_id, addendum.package_item_id)!;
    expect(impact.dates.map((d) => [d.field, d.proposed])).toEqual([
      ["pre_bid_datetime", "2026-10-01"],
      ["q_and_a_release_datetime", "2026-10-05"],
    ]);
    checkAddendum(db, { rfp_id: rfp.rfp_id, package_item_id: addendum.package_item_id, actor_id: NIKKI, apply_dates: ["pre_bid_datetime"], send_back: [] });
    const after = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
    // No zone on the RFP, so the stated 10 AM isn't read: the meeting keeps its own time of day. The answers date waits for a person.
    expect(after.pre_bid_datetime).toBe("2026-10-01T15:00:00.000Z");
    expect(after.q_and_a_release_datetime).toBeNull();
  });

  it("says nothing about a date the RFP already has", () => {
    const { db, rfp, addendum } = seed("Proposals are due October 9, 2026. No other change.");
    expect(impactOf(db, rfp.rfp_id, addendum.package_item_id)!.dates).toEqual([]);
  });
});

describe("addendaToCheck and checkAddendum", () => {
  it("lists only files added after the questions were read, until a person checks them", () => {
    const { db, rfp, addendum, reqs, approved } = seed(ADDENDUM);
    expect(addendaToCheck(db, rfp.rfp_id).map((a) => a.name)).toEqual(["Addendum 2.pdf"]);
    expect(addendumMentionsFor(db, rfp.rfp_id, reqs[0].requirement_id)).toHaveLength(1);
    expect(addendumMentionsFor(db, rfp.rfp_id, reqs[1].requirement_id)).toHaveLength(0);

    const r = checkAddendum(db, { rfp_id: rfp.rfp_id, package_item_id: addendum.package_item_id, actor_id: NIKKI, apply_dates: ["submission_deadline"], send_back: [reqs[0].requirement_id] });
    expect(r).toEqual({ ok: true, message: "Addendum 2.pdf checked: one date moved, 1 answer sent back for another look." });

    const after = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
    // The day moves, the time of day stays; the date not ticked stays put.
    expect(after.submission_deadline).toBe("2026-10-16T21:00:00.000Z");
    expect(after.questions_deadline).toBe("2026-09-25T21:00:00.000Z");
    const answer = db.select().from(S.response_items).where(eq(S.response_items.response_item_id, approved.response_item_id)).get()!;
    expect(answer.status).toBe("needs_source");
    const sent = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.sent_back")).get()!;
    expect(sent.reason).toContain("Addendum 2.pdf mentions this question");

    expect(addendaToCheck(db, rfp.rfp_id)).toEqual([]);
    const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "package_item.addendum_checked")).get()!;
    expect(ev).toMatchObject({ actor_id: NIKKI, related_object_id: addendum.package_item_id });
    expect(ev.metadata).toMatchObject({ mentioned: ["4.01"], sent_back: 1 });
  });

  it("keeps a late-evening deadline's own clock when the day moves (D-052)", () => {
    // 11:59 PM Eastern on October 9 is 03:59 UTC on October 10.
    const { db, rfp, addendum } = seed("The closing date is extended to October 16, 2026.", { submission_deadline: "2026-10-10T03:59:00.000Z" });
    expect(impactOf(db, rfp.rfp_id, addendum.package_item_id)!.dates).toEqual([expect.objectContaining({ field: "submission_deadline", proposed: "2026-10-16" })]);
    checkAddendum(db, { rfp_id: rfp.rfp_id, package_item_id: addendum.package_item_id, actor_id: NIKKI, apply_dates: ["submission_deadline"], send_back: [] });
    const after = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
    expect(after.submission_deadline).toBe("2026-10-17T03:59:00.000Z");
  });

  it("reads 'the same day' on the RFP's clock, and keeps the wall time across a daylight change", () => {
    const late = seed("Proposals are due October 9, 2026.", { submission_deadline: "2026-10-10T03:59:00.000Z" });
    expect(impactOf(late.db, late.rfp.rfp_id, late.addendum.package_item_id)!.dates).toEqual([]);

    // 2:00 PM Central in October (CDT) moves to 2:00 PM Central in November (CST).
    const { db, rfp, addendum } = seed("The closing date is extended to November 6, 2026.", { submission_deadline: "2026-10-09T19:00:00.000Z", submission_timezone: "America/Chicago" });
    checkAddendum(db, { rfp_id: rfp.rfp_id, package_item_id: addendum.package_item_id, actor_id: NIKKI, apply_dates: ["submission_deadline"], send_back: [] });
    expect(db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).get()!.submission_deadline).toBe("2026-11-06T20:00:00.000Z");
  });

  it("needs a named person", () => {
    const { db, rfp, addendum } = seed(ADDENDUM);
    expect(checkAddendum(db, { rfp_id: rfp.rfp_id, package_item_id: addendum.package_item_id, actor_id: " ", apply_dates: [], send_back: [] }).ok).toBe(false);
  });
});

describe("changes an addendum makes without naming the question (AI plan phase 3)", () => {
  const INSURANCE = "Describe the commercial general liability insurance coverage limits the vendor will carry.";
  const TEXT = "Addendum 3. The minimum commercial general liability insurance coverage the vendor must carry is now $5,000,000 per occurrence.";

  function withInsurance() {
    const s = seed(TEXT);
    const q = s.db
      .insert(S.requirements)
      .values({ rfp_id: s.rfp.rfp_id, ordinal: 9, requirement_text: INSURANCE, normalized_requirement: "x", category: "legal", source_label: "7.03", created_at: "2026-09-02T12:00:00.000Z" })
      .returning()
      .get();
    const answer = s.db.insert(S.response_items).values({ rfp_id: s.rfp.rfp_id, requirement_id: q.requirement_id, response_text: "TSI carries $2M.", status: "drafted" }).returning().get();
    return { ...s, q, answer };
  }

  it("offers the passage that shares the question's words as a candidate", () => {
    const { q } = withInsurance();
    const c = addendumCandidates(TEXT, [{ requirement_id: q.requirement_id, requirement_text: INSURANCE }], new Set());
    expect(c).toHaveLength(1);
    expect(c[0].state.addendum_passage).toContain("$5,000,000");
    expect(addendumCandidates(TEXT, [{ requirement_id: "x", requirement_text: "Describe your data backup and recovery process in detail." }], new Set())).toEqual([]);
  });

  it("lists the question once Jev has read the passage as changing it, and sends the answer back with that reason", async () => {
    const { db, rfp, addendum, q, answer } = withInsurance();
    // Nothing read yet: the page spends nothing and shows only what the addendum names.
    expect(impactOf(db, rfp.rfp_id, addendum.package_item_id)!.mentions.map((m) => m.label)).toEqual([]);
    const gateway = {
      judge: async (state: Record<string, unknown>, questions: JudgeQuestion[]) => {
        db.insert(S.ai_runs)
          .values({ correlation_id: "t", task_id: "JUDGE", task_version: "1", kind: "judge", provider: "openai", model_id: "jev-test", judge_adapter: "typesafe", prompt_hash: judgePromptHash(state, questions), schema_version: "1", status: "ok", output: { answers: [{ id: "changes", kind: "noul", probability: 0.93 }] } })
          .run();
        return {} as never;
      },
    };
    expect(await readAddendumChanges(db, gateway, rfp.rfp_id, "t")).toBe(1);
    const impact = impactOf(db, rfp.rfp_id, addendum.package_item_id)!;
    expect(impact.mentions).toEqual([expect.objectContaining({ requirement_id: q.requirement_id, label: "7.03", by: "jev", response_item_id: answer.response_item_id })]);
    // A second pass reads nothing again.
    expect(await readAddendumChanges(db, gateway, rfp.rfp_id, "t")).toBe(0);
    const r = checkAddendum(db, { rfp_id: rfp.rfp_id, package_item_id: addendum.package_item_id, actor_id: NIKKI, apply_dates: [], send_back: [q.requirement_id] });
    expect(r.message).toContain("1 answer sent back");
    const sent = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.sent_back")).get()!;
    expect(sent.reason).toContain("reads as changing this question without naming it");
  });

  it("reads words a scan adds to a file later, though the file's read time does not move (D-466)", async () => {
    const { db, rfp, addendum, q } = withInsurance();
    // Start the file without the insurance words: the page text has nothing to match.
    db.update(S.document_chunks).set({ text: "Addendum 3. See the scanned page.", char_count: 33 }).where(eq(S.document_chunks.package_item_id, addendum.package_item_id)).run();
    const asked: string[] = [];
    const gateway = {
      judge: async (state: Record<string, unknown>, questions: JudgeQuestion[]) => {
        asked.push(String(state.addendum_passage));
        db.insert(S.ai_runs)
          .values({ correlation_id: "t", task_id: "JUDGE", task_version: "1", kind: "judge", provider: "openai", model_id: "jev-test", judge_adapter: "typesafe", prompt_hash: judgePromptHash(state, questions), schema_version: "1", status: "ok", output: { answers: [{ id: "changes", kind: "noul", probability: 0.93 }] } })
          .run();
        return {} as never;
      },
    };
    expect(await readAddendumChanges(db, gateway, rfp.rfp_id, "t")).toBe(0);
    const before = db.select().from(S.package_items).where(eq(S.package_items.package_item_id, addendum.package_item_id)).get()!;

    // The scan read lands: a new chunk joins the file, and nothing on the file itself changes.
    db.insert(S.document_chunks).values({ package_item_id: addendum.package_item_id, rfp_id: rfp.rfp_id, ordinal: 1, locator_type: "page", locator_value: "2", text: TEXT, char_count: TEXT.length }).run();
    expect(db.select().from(S.package_items).where(eq(S.package_items.package_item_id, addendum.package_item_id)).get()).toEqual(before);

    expect(await readAddendumChanges(db, gateway, rfp.rfp_id, "t")).toBe(1);
    expect(asked).toEqual([expect.stringContaining("$5,000,000")]);
    expect(impactOf(db, rfp.rfp_id, addendum.package_item_id)!.mentions).toEqual([expect.objectContaining({ requirement_id: q.requirement_id, by: "jev" })]);
  });

  it("builds a file's word index once, and builds a new one when the words change (D-466)", () => {
    const words = `${TEXT} Built once.`;
    const start = addendumIndexStats.built;
    const first = addendumIndex(words);
    expect(addendumIndex(words)).toBe(first);
    expect(addendumIndexStats.built - start).toBe(1);
    expect(addendumIndex(`${words} More.`)).not.toBe(first);
    expect(addendumIndexStats.built - start).toBe(2);
  });
});

describe("closestSentence", () => {
  it("shows the sentence that matches the question, not the addendum's preamble", () => {
    const passage = "Addendum No. 3. This addendum forms part of the RFP.\nSGI data may be hosted in Canada or in the United States if encrypted.\nThe meeting room has changed.";
    expect(closestSentence("The proponent must host their data in Canada.", passage)).toBe("SGI data may be hosted in Canada or in the United States if encrypted.");
  });
  it("takes a new pre-bid meeting's time from the addendum, and leaves one with no time to Fields (D-259)", () => {
    const timed = seed("A pre-bid meeting will be held October 1, 2026 at 10:00 AM via Teams.", { submission_timezone: "America/New_York" });
    expect(impactOf(timed.db, timed.rfp.rfp_id, timed.addendum.package_item_id)!.dates).toEqual([expect.objectContaining({ field: "pre_bid_datetime", proposed: "2026-10-01", time: "10:00:00" })]);
    checkAddendum(timed.db, { rfp_id: timed.rfp.rfp_id, package_item_id: timed.addendum.package_item_id, actor_id: NIKKI, apply_dates: ["pre_bid_datetime"], send_back: [] });
    expect(timed.db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, timed.rfp.rfp_id)).get()!.pre_bid_datetime).toBe("2026-10-01T14:00:00.000Z");

    const untimed = seed("A pre-bid meeting will be held October 1, 2026.");
    expect(impactOf(untimed.db, untimed.rfp.rfp_id, untimed.addendum.package_item_id)!.dates).toEqual([]);

    // With no zone on the RFP, "10:00 AM" could be anyone's clock: not read, so the new meeting is left to Fields,
    // and a date the RFP already had keeps its own time of day.
    const zoneless = seed("A pre-bid meeting will be held October 1, 2026 at 10:00 AM via Teams.");
    expect(impactOf(zoneless.db, zoneless.rfp.rfp_id, zoneless.addendum.package_item_id)!.dates).toEqual([]);
    const moved = seed("The submission deadline is extended. Proposals are due October 16, 2026 at 2:00 PM.");
    const [due] = impactOf(moved.db, moved.rfp.rfp_id, moved.addendum.package_item_id)!.dates;
    expect(due).toMatchObject({ field: "submission_deadline", proposed: "2026-10-16", time: null });
  });

  it("reads a questions deadline that mentions the posted RFP as the deadline", () => {
    const { db, rfp, addendum } = seed("Questions regarding the posted RFP are due September 30, 2026.");
    expect(impactOf(db, rfp.rfp_id, addendum.package_item_id)!.dates.map((d) => [d.field, d.proposed])).toEqual([["questions_deadline", "2026-09-30"]]);
  });

  it("reads a time of day only when it says a.m./p.m. or has minutes, and names no zone", () => {
    expect(timeAfter(" at 10:00 AM via Teams")).toBe("10:00:00");
    expect(timeAfter(", 2 p.m.")).toBe("14:00:00");
    // A zone named after the time may not be the RFP's clock: Saskatchewan's CST isn't Chicago's (D-052).
    expect(timeAfter(" at 2:00 PM CST.")).toBeNull();
    expect(timeAfter(" at 10 a.m. Central")).toBeNull();
    expect(timeAfter(" @ 14:30 local")).toBe("14:30:00");
    expect(timeAfter(" at 12 PM")).toBe("12:00:00");
    expect(timeAfter(" at 12:15 a.m.")).toBe("00:15:00");
    expect(timeAfter(". Answers follow")).toBeNull();
    expect(timeAfter(" at 10 via Teams")).toBeNull();
  });
});
