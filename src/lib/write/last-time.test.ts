import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordReceipt } from "@/lib/export/submission";
import { answerRows } from "./answers";
import { recordEvent } from "@/lib/export/paths";
import { clientKey, lastBid, lastBidPhrase, lastTime, questionSimilarity, reuseSource, reusedFrom, shippedAnswers, sourceWords, startFromLastTime } from "./last-time";

/** D-519: drafting waits for the pursue decision again, for this test only. */
const offBeforePursue = () => {
  vi.stubEnv("DRAFT_BEFORE_PURSUE", "off");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};

const NOW = new Date("2026-09-23T15:00:00Z");
const NIKKI = "nikki.parker";

function rfp(db: Db, values: Partial<typeof S.rfp_opportunities.$inferInsert>) {
  return db.insert(S.rfp_opportunities).values({ rfp_name: "RFP", issuer_name: "City of Springfield", lifecycle_state: "drafting", ...values }).returning().get();
}

function question(db: Db, rfp_id: string, text: string, ordinal: number) {
  return db.insert(S.requirements).values({ rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind: "question", ordinal }).returning().get();
}

function answer(db: Db, q: { rfp_id: string; requirement_id: string }, text: string, status: "approved" | "drafted" = "approved") {
  return db.insert(S.response_items).values({ rfp_id: q.rfp_id, requirement_id: q.requirement_id, response_text: text, status, source_content_item_ids: ["lib-1"] }).returning().get();
}

/** A package export, as the Word and questionnaire exports record it: the answer versions the file carries. */
function exported(db: Db, rfp_id: string, event_type: "export.docx_created" | "export.xlsx_filled", ids: string[], related_object_id: string | null = null) {
  recordEvent(db, { rfp_id, event_type, actor_id: NIKKI, correlation_id: "x", related_object_id, metadata: { path: "f", response_item_ids: ids } });
}

function seed() {
  const db = openDb(":memory:");
  const old = rfp(db, { rfp_name: "Springfield collections 2023", issuer_name: "The City of Springfield", lifecycle_state: "lost_closed", submission_deadline: "2023-05-01T17:00:00Z" });
  const now = rfp(db, { rfp_name: "Springfield collections 2026", submission_deadline: "2026-10-15T17:00:00Z" });
  rfp(db, { rfp_name: "Other client", issuer_name: "County of Shelbyville", lifecycle_state: "won_closed", submission_deadline: "2024-01-01T00:00:00Z" });
  db.insert(S.outcome_records).values({ rfp_id: old.rfp_id, final_outcome: "lost", outcome_reason: "price", confirmed_at: "2023-07-01T00:00:00Z" }).run();

  const oldExp = question(db, old.rfp_id, "Describe your experience collecting municipal debt.", 0);
  const oldRates = question(db, old.rfp_id, "Provide your contingency fee rates.", 1);
  const oldStaff = question(db, old.rfp_id, "How many collectors will work this account?", 2);
  answer(db, oldExp, "TSI has collected for 40 cities since 1990.");
  const sentRates = answer(db, oldRates, "18% contingency.");
  answer(db, oldStaff, "Six collectors.", "drafted");
  db.insert(S.answer_outcome_marks).values({ rfp_id: old.rfp_id, requirement_id: oldRates.requirement_id, response_item_id: sentRates.response_item_id, mark: "rework", marked_by: NIKKI }).run();

  const exp = question(db, now.rfp_id, "Describe your experience in collecting municipal debt.", 0);
  const rates = question(db, now.rfp_id, "Provide your contingency fee rates.", 1);
  const staff = question(db, now.rfp_id, "How many collectors will work this account?", 2);
  const fresh = question(db, now.rfp_id, "Describe your data security program.", 3);
  return { db, old, now, exp, rates, staff, fresh };
}

describe("finding the last bid", () => {
  it("treats small differences in the issuer's name as one client", () => {
    expect(clientKey("The City of Springfield, Inc.")).toBe(clientKey("City of Springfield"));
    expect(clientKey("City of Springfield")).not.toBe(clientKey("County of Springfield"));
  });

  it("reads the last submission to the client and how it ended", () => {
    const { db, now } = seed();
    const b = lastBid(db, now.rfp_id)!;
    expect(b).toMatchObject({ rfp_name: "Springfield collections 2023", year: "2023", outcome: "lost", reason: "price" });
    expect(lastBidPhrase(b)).toBe("2023, lost");
  });

  it("ignores clients TSI hasn't submitted to, and bids that never went out", () => {
    const { db } = seed();
    const lone = rfp(db, { issuer_name: "Brand New Client", submission_deadline: "2026-10-01T00:00:00Z" });
    expect(lastBid(db, lone.rfp_id)).toBeNull();
    const again = rfp(db, { issuer_name: "Brand New Client", lifecycle_state: "no_pursue_closed", submission_deadline: "2025-01-01T00:00:00Z" });
    expect(again).toBeTruthy();
    expect(lastBid(db, lone.rfp_id)).toBeNull();
  });
});

describe("start from last time", () => {
  it("matches reworded questions, and leaves new ones, rework marks and unapproved answers out", () => {
    const { db, now, exp, rates, staff } = seed();
    expect(questionSimilarity("Describe your experience in collecting municipal debt.", "Describe your experience collecting municipal debt.")).toBeGreaterThanOrEqual(0.8);
    const lt = lastTime(db, now.rfp_id)!;
    expect(lt.matches.map((m) => [m.requirement_id, !!m.sent, m.rework])).toEqual([
      [exp.requirement_id, true, false],
      [rates.requirement_id, true, true],
      [staff.requirement_id, false, false],
    ]);
    expect(lt).toMatchObject({ new_questions: 1, ready: 1 });
  });

  it("starts matched questions from what was sent, as drafts that still need review", () => {
    const { db, now, exp, rates } = seed();
    const r = startFromLastTime(db, { rfp_id: now.rfp_id, actor_id: NIKKI }, NOW);
    expect(r).toEqual({ ok: true, message: "1 answer starts from the 2023 submission. 1 new question is left to draft." });

    const [item] = db.select().from(S.response_items).where(eq(S.response_items.rfp_id, now.rfp_id)).all();
    expect(item).toMatchObject({ requirement_id: exp.requirement_id, version: 1, status: "drafted", response_text: "TSI has collected for 40 cities since 1990.", source_content_item_ids: ["lib-1"], governance_flags: [], edited_by: NIKKI });
    expect(reusedFrom(db, item.response_item_id)).toMatchObject({ year: "2023", rfp_name: "Springfield collections 2023" });

    const rows = answerRows(db, now.rfp_id, [NIKKI]);
    expect(rows.find((x) => x.requirement_id === exp.requirement_id)?.status).toBe("drafted");
    expect(rows.find((x) => x.requirement_id === rates.requirement_id)?.status).toBeNull();

    // A second click has nothing left to do.
    expect(startFromLastTime(db, { rfp_id: now.rfp_id, actor_id: NIKKI }, NOW).ok).toBe(false);
    expect(lastTime(db, now.rfp_id)!.ready).toBe(0);
  });

  it("D-233: brings the words along without the last bid's graphics, which were that RFP's exhibits", () => {
    const { db, old, now, exp } = seed();
    const sent = db.select().from(S.response_items).where(eq(S.response_items.rfp_id, old.rfp_id)).all().find((r) => r.response_text.startsWith("TSI has collected"))!;
    db.update(S.response_items).set({ response_text: "TSI has collected for 40 cities since 1990.\n\n[[figure:5ae3e2da-44e2-4e88-a4b7-a3f6bddde86f]]" }).where(eq(S.response_items.response_item_id, sent.response_item_id)).run();
    expect(startFromLastTime(db, { rfp_id: now.rfp_id, actor_id: NIKKI }, NOW).ok).toBe(true);
    const item = db.select().from(S.response_items).where(eq(S.response_items.requirement_id, exp.requirement_id)).get()!;
    expect(item.response_text).toBe("TSI has collected for 40 cities since 1990.");
  });

  it("reuses the version that went out, not a later approved one", () => {
    const { db, old, now, exp } = seed();
    const oldExp = lastTime(db, now.rfp_id)!.matches.find((m) => m.requirement_id === exp.requirement_id)!;
    const sent = oldExp.sent!;
    // The package went out with version 1; version 2 was approved after the bid, and exported after it.
    exported(db, old.rfp_id, "export.docx_created", [sent.response_item_id]);
    recordEvent(db, { rfp_id: old.rfp_id, event_type: "submission.authorized", actor_id: NIKKI, correlation_id: "x", metadata: {} });
    const later = db
      .insert(S.response_items)
      .values({ rfp_id: old.rfp_id, requirement_id: oldExp.prior_requirement_id, version: 2, response_text: "TSI has collected for 50 cities since 1990.", status: "approved" })
      .returning()
      .get();
    exported(db, old.rfp_id, "export.docx_created", [later.response_item_id]);

    expect(shippedAnswers(db, old.rfp_id)).toEqual(new Set([sent.response_item_id]));
    const lt = lastTime(db, now.rfp_id)!;
    expect(lt.matches.find((m) => m.requirement_id === exp.requirement_id)?.sent?.response_text).toBe("TSI has collected for 40 cities since 1990.");
    // An approved answer the package didn't carry wasn't sent.
    expect(lt.matches.filter((m) => m.sent).map((m) => m.requirement_id)).toEqual([exp.requirement_id]);
  });

  it("reads each file of the package: the Word document and every questionnaire, the last export of each", () => {
    const { db, old } = seed();
    exported(db, old.rfp_id, "export.docx_created", ["a"]);
    exported(db, old.rfp_id, "export.docx_created", ["b"]);
    exported(db, old.rfp_id, "export.xlsx_filled", ["c"], "sheet-1");
    exported(db, old.rfp_id, "export.xlsx_filled", ["d"], "sheet-2");
    expect(shippedAnswers(db, old.rfp_id)).toEqual(new Set(["b", "c", "d"]));
  });

  it("falls back to the latest approved version when no export recorded what went out", () => {
    const { db, old, now, exp } = seed();
    const prior = lastTime(db, now.rfp_id)!.matches.find((m) => m.requirement_id === exp.requirement_id)!.prior_requirement_id;
    // An export from before exports kept their answers.
    recordEvent(db, { rfp_id: old.rfp_id, event_type: "export.docx_created", actor_id: NIKKI, correlation_id: "x", metadata: { path: "f" } });
    db.insert(S.response_items).values({ rfp_id: old.rfp_id, requirement_id: prior, version: 2, response_text: "Version two.", status: "approved" }).run();
    db.insert(S.response_items).values({ rfp_id: old.rfp_id, requirement_id: prior, version: 3, response_text: "Version three, never approved.", status: "drafted" }).run();
    expect(shippedAnswers(db, old.rfp_id)).toBeNull();
    expect(lastTime(db, now.rfp_id)!.matches.find((m) => m.requirement_id === exp.requirement_id)?.sent?.response_text).toBe("Version two.");
  });

  it("waits for the pursue decision like any drafting", () => {
    offBeforePursue(); // D-519: the vault rule, with the switch turned back
    const { db, now } = seed();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).where(eq(S.rfp_opportunities.rfp_id, now.rfp_id)).run();
    const r = startFromLastTime(db, { rfp_id: now.rfp_id, actor_id: NIKKI }, NOW);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("pursue decision");
  });
});

describe("what was sent last time", () => {
  /** The 2023 experience answer: v1 approved before the bid went out, v2 reworded and approved after. */
  function rebid() {
    const s = seed();
    const oldExp = s.db.select().from(S.requirements).where(eq(S.requirements.rfp_id, s.old.rfp_id)).all().find((q) => q.ordinal === 0)!;
    const v1 = s.db.select().from(S.response_items).where(eq(S.response_items.requirement_id, oldExp.requirement_id)).get()!;
    s.db.update(S.response_items).set({ created_at: "2023-04-20T12:00:00.000Z", owner_approved_at: "2023-04-21T12:00:00.000Z" }).where(eq(S.response_items.response_item_id, v1.response_item_id)).run();
    const v2 = s.db
      .insert(S.response_items)
      .values({ rfp_id: s.old.rfp_id, requirement_id: oldExp.requirement_id, version: 2, response_text: "Reworded for the library in August.", status: "approved", owner_approved_at: "2023-08-02T12:00:00.000Z", created_at: "2023-08-01T12:00:00.000Z" })
      .returning()
      .get();
    const sentFor = () => lastTime(s.db, s.now.rfp_id)!.matches.find((m) => m.requirement_id === s.exp.requirement_id)!.sent;
    return { ...s, oldExp, v1, v2, sentFor };
  }
  const shown = (r: typeof S.response_items.$inferSelect) => ({ response_item_id: r.response_item_id, response_text: r.response_text });

  it("with no receipt, starts from the highest approved version, as before", () => {
    const { v2, sentFor } = rebid();
    expect(sentFor()).toEqual(shown(v2));
  });

  it("with a receipt that names what shipped, starts from exactly that answer", () => {
    const { db, old, v1, v2, oldExp, sentFor } = rebid();
    // Without v2, v1 is the latest approved answer when the receipt is recorded, as in the export.
    db.delete(S.response_items).where(eq(S.response_items.response_item_id, v2.response_item_id)).run();
    db.insert(S.submission_authorizations).values({ rfp_id: old.rfp_id, package_version: "v1", package_checksum: "abc", submission_method: "portal", authorized_by: NIKKI }).run();
    const receipt = recordReceipt(db, { rfp_id: old.rfp_id, submitted_by: NIKKI, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [], submitted_at: "2023-05-01T17:00:00.000Z" });
    expect(receipt.ok).toBe(true);
    if (!receipt.ok) return;
    const oldRates = db.select().from(S.response_items).where(eq(S.response_items.rfp_id, old.rfp_id)).all().find((r) => r.response_text === "18% contingency.")!;
    const event = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "submission.receipt_recorded")).get()!;
    // D-545: a question never approved in Signet ships at its latest version, named as unapproved.
    const unapproved = (event.metadata as { unapproved: string[] }).unapproved;
    expect(unapproved).toHaveLength(1);
    expect(new Set(receipt.value.shipped_response_item_ids)).toEqual(new Set([v1.response_item_id, oldRates.response_item_id, ...unapproved]));
    expect(event.metadata).toMatchObject({ shipped_answers: 3 });

    // A later version, approved and even dated before the receipt, still isn't what shipped.
    db.insert(S.response_items).values({ rfp_id: old.rfp_id, requirement_id: oldExp.requirement_id, version: 2, response_text: "Edited after.", status: "approved", created_at: "2023-04-30T00:00:00.000Z" }).run();
    expect(sentFor()).toEqual(shown(v1));
  });
});

describe("a bid the client cancelled before it went out (D-224)", () => {
  /** The 2023 bid went out; a 2026 bid to the same client was cancelled with one answer approved and one still a draft. */
  function reissue() {
    const s = seed();
    const fau = rfp(s.db, { rfp_name: "Springfield collections, cancelled", lifecycle_state: "cancelled_closed", submission_deadline: "2026-06-01T17:00:00Z" });
    const exp = question(s.db, fau.rfp_id, "Describe your experience collecting municipal debt.", 0);
    const staff = question(s.db, fau.rfp_id, "How many collectors will work this account?", 1);
    const approved = answer(s.db, exp, "TSI has collected for 45 cities since 1990.");
    const draft = answer(s.db, staff, "Eight collectors.", "drafted");
    return { ...s, fau, approved, draft };
  }

  it("starts from its approved answers when it came after the last submission", () => {
    const { db, now, fau, exp, rates, staff } = reissue();
    expect(reuseSource(db, now.rfp_id)).toMatchObject({ rfp_id: fau.rfp_id, year: "2026", went_out: false, outcome: "cancelled" });
    // The decision page's "last bid" is still the last one TSI submitted.
    expect(lastBid(db, now.rfp_id)).toMatchObject({ year: "2023", went_out: true });
    const lt = lastTime(db, now.rfp_id)!;
    expect(lt.matches.map((m) => [m.requirement_id, m.sent?.response_text ?? null])).toEqual([
      [exp.requirement_id, "TSI has collected for 45 cities since 1990."],
      // The cancelled bid didn't ask this one, so the 2023 submission's answer stands (still marked for rework).
      [rates.requirement_id, "18% contingency."],
      [staff.requirement_id, null],
    ]);
    expect(sourceWords(lt.bid)).toBe("the cancelled 2026 bid");
    const r = startFromLastTime(db, { rfp_id: now.rfp_id, actor_id: NIKKI }, NOW);
    expect(r).toEqual({ ok: true, message: "1 answer starts from the cancelled 2026 bid. 1 new question is left to draft." });
    const [item] = db.select().from(S.response_items).where(eq(S.response_items.rfp_id, now.rfp_id)).all();
    expect(reusedFrom(db, item.response_item_id)).toMatchObject({ rfp_id: fau.rfp_id, year: "2026", went_out: false });
  });

  it("D-613: an approved answer under a newer draft does not make the cancelled bid the one to start from", () => {
    const { db, now, exp } = reissue();
    const fauExp = db.select().from(S.response_items).where(eq(S.response_items.status, "approved")).all().find((r) => r.response_text.includes("45 cities"))!;
    db.insert(S.response_items).values({ rfp_id: fauExp.rfp_id, requirement_id: fauExp.requirement_id, version: 2, response_text: "TSI has collected for 46 cities.", status: "drafted" }).run();
    expect(exp.rfp_id).toBe(now.rfp_id);
    expect(reuseSource(db, now.rfp_id)).toMatchObject({ year: "2023", went_out: true });
  });

  it("falls back to the last submission for a question the cancelled bid has no approved answer to", () => {
    const { db, now, fau, approved, draft, exp, rates, staff } = reissue();
    db.update(S.response_items).set({ status: "drafted" }).where(eq(S.response_items.response_item_id, approved.response_item_id)).run();
    db.update(S.response_items).set({ status: "approved" }).where(eq(S.response_items.response_item_id, draft.response_item_id)).run();
    const lt = lastTime(db, now.rfp_id)!;
    expect(lt.bid.rfp_id).toBe(fau.rfp_id);
    expect(lt.matches.filter((m) => m.sent).map((m) => [m.requirement_id, m.sent!.response_text, m.from.year])).toEqual([
      [exp.requirement_id, "TSI has collected for 40 cities since 1990.", "2023"],
      [rates.requirement_id, "18% contingency.", "2023"],
      [staff.requirement_id, "Eight collectors.", "2026"],
    ]);
    const r = startFromLastTime(db, { rfp_id: now.rfp_id, actor_id: NIKKI }, NOW);
    expect(r.message).toBe("1 answer starts from the cancelled 2026 bid and 1 from the 2023 submission. 1 new question is left to draft.");
    const items = db.select().from(S.response_items).where(eq(S.response_items.rfp_id, now.rfp_id)).all();
    expect(items.map((i) => reusedFrom(db, i.response_item_id)?.went_out).sort()).toEqual([false, true]);
  });

  it("never treats an export of a cancelled bid as what went out: only approved answers count", () => {
    const { db, now, fau, draft, staff } = reissue();
    exported(db, fau.rfp_id, "export.docx_created", [draft.response_item_id]);
    expect(lastTime(db, now.rfp_id)!.matches.find((m) => m.requirement_id === staff.requirement_id)?.sent).toBeNull();
  });

  it("leaves out a duplicate, a cancelled bid with nothing approved, and one older than the last submission", () => {
    const dup = reissue();
    recordEvent(dup.db, { rfp_id: dup.fau.rfp_id, event_type: "rfp.state_changed", actor_id: NIKKI, correlation_id: "x", previous_state: "drafting", new_state: "cancelled_closed", metadata: { by_hand: true, close_reason: "duplicate" } });
    expect(reuseSource(dup.db, dup.now.rfp_id)).toMatchObject({ year: "2023", went_out: true });

    const bare = reissue();
    bare.db.update(S.response_items).set({ status: "drafted" }).where(eq(S.response_items.response_item_id, bare.approved.response_item_id)).run();
    expect(reuseSource(bare.db, bare.now.rfp_id)).toMatchObject({ year: "2023", went_out: true });

    const older = reissue();
    older.db.update(S.rfp_opportunities).set({ submission_deadline: "2022-06-01T17:00:00Z" }).where(eq(S.rfp_opportunities.rfp_id, older.fau.rfp_id)).run();
    expect(reuseSource(older.db, older.now.rfp_id)).toMatchObject({ year: "2023", went_out: true });
  });

  it("is the source on its own when the client was never sent a bid", () => {
    const { db, now, old } = reissue();
    db.delete(S.outcome_records).where(eq(S.outcome_records.rfp_id, old.rfp_id)).run();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).where(eq(S.rfp_opportunities.rfp_id, old.rfp_id)).run();
    expect(lastBid(db, now.rfp_id)).toBeNull();
    expect(reuseSource(db, now.rfp_id)).toMatchObject({ year: "2026", went_out: false });
    expect(lastTime(db, now.rfp_id)!.ready).toBe(1);
  });
});
