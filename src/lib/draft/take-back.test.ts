import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { draftedCheck } from "./draft";
import { heldByGuess } from "./guess-hold";
import { setAsideSignetWork } from "./untouched";
import { firstDraftsTakenBack, PUT_BACK, putBackPreview, putBackRun, TAKEN_BACK, takeBackPreview, takeBackRun } from "./take-back";

/** D-506: Take back this run withdraws what a first-drafts run wrote, and only what nobody changed since. */

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "press-1" };

function seed(n: number) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const qs = Array.from({ length: n }, (_, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get(),
  );
  return { db, rfp, qs };
}

type Db = ReturnType<typeof openDb>;

/** A finished drafting run, as the queue leaves it. */
const run = (db: Db, rfp_id: string, correlation_id: string, payload: Record<string, unknown>, finished = true) =>
  db
    .insert(S.jobs)
    .values({ kind: "drafting", rfp_id, correlation_id, status: finished ? "succeeded" : "running", payload, finished_at: finished ? new Date().toISOString() : null, heartbeat_at: new Date().toISOString() })
    .returning()
    .get();

/** One draft the run wrote, with what the drafter records. */
function drafted(db: Db, rfp_id: string, requirement_id: string, correlation_id: string, text = "TSI encrypts data at rest.") {
  const check = draftedCheck(db, requirement_id, text);
  const row = db.insert(S.response_items).values({ rfp_id, requirement_id, version: 1, response_text: text }).returning().get();
  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "response_item.drafted",
    actor_type: "system",
    actor_id: "draft.draftResponse",
    related_object_type: "response_item",
    related_object_id: row.response_item_id,
    metadata: { requirement_id, version: 1, ...check },
  });
  db.update(S.requirements).set({ status: "drafted" }).where(eq(S.requirements.requirement_id, requirement_id)).run();
  return row;
}

describe("Take back this run (D-506)", () => {
  it("withdraws every draft of the newest first-drafts run that nobody changed, and keeps the one a person edited", () => {
    const { db, rfp, qs } = seed(3);
    const c = `autopilot-${rfp.rfp_id}-1`;
    run(db, rfp.rfp_id, c, { autopilot: true });
    const rows = qs.map((q) => drafted(db, rfp.rfp_id, q.requirement_id, c));
    // A person works on the second draft after the run.
    recordEvent(db, { correlation_id: "edit-1", rfp_id: rfp.rfp_id, event_type: "response_item.edited", actor_type: "user", actor_id: "joana.neal", related_object_type: "response_item", related_object_id: rows[1].response_item_id });

    expect(takeBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: true, correlation_id: c });
    const done = takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id });
    expect(done).toMatchObject({ ok: true, reversed: ["The draft of 1.02", "The draft of 1.00"], kept: [{ what: "The draft of 1.01", why: "Someone worked on it since, so it stays." }] });
    expect(db.select().from(S.response_items).all().map((r) => r.response_item_id)).toEqual([rows[1].response_item_id]);
    // The questions are back where the run found them, and the record says who took them back and why.
    expect(db.select().from(S.requirements).where(eq(S.requirements.requirement_id, qs[0].requirement_id)).get()?.status).toBe(qs[0].status);
    const withdrawn = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.draft_withdrawn")).all();
    expect(withdrawn).toHaveLength(2);
    expect(withdrawn.every((e) => e.actor_id === "nikki.parker" && e.reason === TAKEN_BACK && (e.metadata as { undoes_run?: string }).undoes_run === c)).toBe(true);

    // Pressed again, only the kept draft is left, and it still stays.
    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: false, reversed: [], kept: [{ what: "The draft of 1.01" }] });
  });

  it("waits while the run is still drafting, and never takes back a person's own Draft all", () => {
    const { db, rfp, qs } = seed(2);
    run(db, rfp.rfp_id, "draft-all-1", {});
    drafted(db, rfp.rfp_id, qs[0].requirement_id, "draft-all-1");
    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: false, message: "No first drafts ran on this RFP." });

    const c = `autopilot-${rfp.rfp_id}-2`;
    run(db, rfp.rfp_id, c, { autopilot: true }, false);
    drafted(db, rfp.rfp_id, qs[1].requirement_id, c);
    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: false, message: expect.stringMatching(/still running/) });
    expect(db.select().from(S.response_items).all()).toHaveLength(2);
  });

  it("puts back what it took back, as it was, and can take it back again (D-506b)", () => {
    const { db, rfp, qs } = seed(3);
    const c = `autopilot-${rfp.rfp_id}-3`;
    run(db, rfp.rfp_id, c, { autopilot: true });
    const rows = qs.slice(0, 2).map((q) => drafted(db, rfp.rfp_id, q.requirement_id, c));
    const source = db.insert(S.source_references).values({ source_object_type: "content_item", source_object_id: "ci-1", locator_type: "section", locator_value: "1", evidence_text: "At rest.", captured_by: "signet" }).returning().get();
    db.update(S.response_items).set({ source_reference_ids: [source.source_reference_id] }).where(eq(S.response_items.response_item_id, rows[0].response_item_id)).run();
    const guess = db
      .insert(S.proposed_changes)
      .values({ rfp_id: rfp.rfp_id, source: "best_guess", batch_id: c, target_type: "response_item", target_id: qs[2].requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "signet" })
      .returning()
      .get();
    expect(putBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: false });

    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true });
    expect(db.select().from(S.response_items).all()).toHaveLength(0);
    expect(db.select().from(S.source_references).all()).toHaveLength(0);
    expect(firstDraftsTakenBack(db, rfp.rfp_id)).toBe(true);
    expect(putBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: true, drafts: 2, guesses: 1 });

    // A person answers the second question in the meantime: its draft stays out.
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: qs[1].requirement_id, version: 1, response_text: "Mine." }).run();
    const back = putBackRun(db, NIKKI, { rfp_id: rfp.rfp_id });
    expect(back).toMatchObject({ ok: true, reversed: ["The draft of 1.00", "The best guess for 1.02"], kept: [{ what: "The draft of 1.01", why: "The question has an answer now, so the draft stays out." }] });
    const restored = db.select().from(S.response_items).where(eq(S.response_items.response_item_id, rows[0].response_item_id)).get();
    expect(restored).toMatchObject({ response_text: rows[0].response_text, version: 1, source_reference_ids: [source.source_reference_id] });
    expect(db.select().from(S.source_references).all()).toHaveLength(1);
    expect(db.select().from(S.requirements).where(eq(S.requirements.requirement_id, qs[0].requirement_id)).get()?.status).toBe("drafted");
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, guess.proposed_change_id)).get()).toMatchObject({ decision: "pending", note: null });
    const put = db.select().from(S.workflow_events).where(eq(S.workflow_events.reason, PUT_BACK)).all();
    expect(put.map((e) => e.event_type).sort()).toEqual(["proposed_change.put_back", "response_item.draft_put_back"]);
    expect(firstDraftsTakenBack(db, rfp.rfp_id)).toBe(false);
    expect(putBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: false });

    // The run can be taken back again, and put back again.
    expect(takeBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: true });
    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true, reversed: ["The draft of 1.00", "The best guess for 1.02"] });
    expect(firstDraftsTakenBack(db, rfp.rfp_id)).toBe(true);
    expect(putBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true, reversed: ["The draft of 1.00", "The best guess for 1.02"] });
  });

  it("never counts what an edit set aside as taken back, held, or there to put back (D-521)", () => {
    const { db, rfp, qs } = seed(3);
    const c = `autopilot-${rfp.rfp_id}-3`;
    run(db, rfp.rfp_id, c, { autopilot: true });
    qs.slice(0, 2).forEach((q) => drafted(db, rfp.rfp_id, q.requirement_id, c));
    db.insert(S.proposed_changes).values({ rfp_id: rfp.rfp_id, source: "best_guess", batch_id: c, target_type: "response_item", target_id: qs[2].requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "signet" }).run();
    // A person removes the second and third questions: Signet's draft and guess on them are set aside under the edit.
    const edit = { principal: { actor_id: "nikki.parker", correlation_id: "edit-1", via: "button" as const }, correlation_id: "edit-1" };
    expect(setAsideSignetWork(db, qs[1].requirement_id, edit)).toBe(1);
    expect(setAsideSignetWork(db, qs[2].requirement_id, edit)).toBe(1);
    expect(heldByGuess(db, rfp.rfp_id).has(qs[2].requirement_id)).toBe(false);
    expect(firstDraftsTakenBack(db, rfp.rfp_id)).toBe(false);
    expect(putBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: false });

    // Take back withdraws only what the run still has, and Put back offers only that.
    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true, reversed: ["The draft of 1.00"] });
    expect(putBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: true, drafts: 1, guesses: 0 });
  });

  it("puts back an expert question a plan-mode run asked, and its draft", () => {
    const { db, rfp, qs } = seed(1);
    const c = `autopilot-${rfp.rfp_id}-4`;
    run(db, rfp.rfp_id, c, { autopilot: true });
    const row = drafted(db, rfp.rfp_id, qs[0].requirement_id, c);
    const q = db
      .insert(S.sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id: qs[0].requirement_id, response_item_id: row.response_item_id, domain: "security", subject: "s", body: "b", status: "pending_dispatch_approval" })
      .returning()
      .get();
    recordEvent(db, { correlation_id: c, rfp_id: rfp.rfp_id, event_type: "sme_question.drafted", actor_type: "system", actor_id: "draft", related_object_type: "sme_question", related_object_id: q.sme_question_id, metadata: { requirement_id: qs[0].requirement_id } });

    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true, reversed: ["The expert question about 1.00", "The draft of 1.00"] });
    expect(putBackPreview(db, rfp.rfp_id)).toMatchObject({ ok: true, drafts: 2 });
    expect(putBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true, reversed: ["The draft of 1.00", "The expert question about 1.00"] });
    expect(db.select().from(S.sme_questions).get()?.status).toBe("pending_dispatch_approval");
    expect(db.select().from(S.response_items).all()).toHaveLength(1);
    // And again: both come off a second time.
    expect(takeBackRun(db, NIKKI, { rfp_id: rfp.rfp_id })).toMatchObject({ ok: true, reversed: ["The expert question about 1.00", "The draft of 1.00"] });
  });
});
