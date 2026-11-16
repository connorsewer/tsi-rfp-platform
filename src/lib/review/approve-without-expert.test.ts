import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import { people, requirement_gates, requirements, response_items, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { seedAccounts } from "@/test/people";
import { closedByApproval, deskEntries, makeExpertRequest } from "./expert-desk";
import { recordEvent } from "@/lib/domain/events";
import { stopPage } from "./expert-page";
import { entryRef, recordExpertAnswer } from "./review-links";
import { approveWithoutExpert, sendBack } from "./states";

/**
 * Signet Lite B5 (D-489). "Approve without expert input" approves a version and closes the expert questions already
 * sent for it, with the person's name and reason. An answered question is never closed, a gate question stays, and
 * Send back on that version opens what it closed again, on the expert's link too.
 */

const JOANA = { person_id: "p-joana", actor_id: "joana.silva" } as const;

function seed() {
  const db: Db = openDb(":memory:");
  seedAccounts(db, JOANA);
  db.insert(people).values({ person_id: "p-xena", name: "Xena Patel" }).run();
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "B5 test", issuer_name: "City of Testing", line_of_business: "ARM", lifecycle_state: "domain_review", submission_deadline: "2099-01-01T00:00:00.000Z" })
    .returning()
    .get();
  const req = (ordinal: number) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `Requirement ${ordinal}`, normalized_requirement: `requirement ${ordinal}`, category: "pricing", source_label: `Q${ordinal}` })
      .returning()
      .get();
  const answer = (requirement_id: string) =>
    db
      .insert(response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id, version: 1, response_text: "TSI charges 18% on first placement.", status: "needs_domain_review", governance_flags: [], source_reference_ids: [] })
      .returning()
      .get();
  /** A question already sent to Xena, on her link. */
  const sent = (requirement_id: string) => {
    const q = db
      .insert(sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id, response_item_id: null, domain: "pricing", sme_person_id: "p-xena", subject: "The fee", body: "What is the fee?", status: "awaiting_response" })
      .returning()
      .get();
    const link = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: "p-xena", requested_by: JOANA.actor_id });
    if (!link.ok) throw new Error(link.message);
    return { q, review_id: link.request.review_id, token: link.token };
  };
  const status = (id: string) => db.select({ s: sme_questions.status }).from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()?.s;
  const linkOf = (id: string) => db.select({ s: review_requests.status }).from(review_requests).where(eq(review_requests.review_id, id)).get()?.s;
  return { db, rfp_id: rfp.rfp_id, req, answer, sent, status, linkOf };
}

describe("approve without expert input (Signet Lite B5)", () => {
  it("approves and closes every sent question on the answer, with the person's reason, and stops its link item", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    const two = s.sent(r.requirement_id);
    const out = approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "Nikki confirmed the fee on the call", seen: [one.q.sme_question_id, two.q.sme_question_id] });
    expect(out).toMatchObject({ ok: true, closed: [{ name: "Xena Patel" }, { name: "Xena Patel" }] });
    expect(s.db.select().from(response_items).where(eq(response_items.response_item_id, a.response_item_id)).get()!.status).toBe("approved");
    expect([s.status(one.q.sme_question_id), s.status(two.q.sme_question_id)]).toEqual(["withdrawn", "withdrawn"]);
    expect([s.linkOf(one.review_id), s.linkOf(two.review_id)]).toEqual(["revoked", "revoked"]);
    const closed = s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.withdrawn")).all();
    expect(closed).toHaveLength(2);
    expect(closed[0]).toMatchObject({ actor_id: JOANA.actor_id, reason: "Nikki confirmed the fee on the call", previous_state: "awaiting_response", metadata: { reason: "approved_without_expert" } });
  });

  it("tells the expert on their link that the question is no longer needed, who approved and when", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    const before = deskEntries(s.db, { rfp_id: s.rfp_id, person_id: "p-xena" }, one.token!);
    expect(before).toHaveLength(1);
    expect(before[0].closed).toBeUndefined();
    approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] });
    const after = deskEntries(s.db, { rfp_id: s.rfp_id, person_id: "p-xena" }, one.token!);
    expect(after).toMatchObject([{ title: "The fee", closed: { by: "Joana Silva", at: expect.any(String) } }]);
  });

  it("refuses when no question is open, and when the reason is empty", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [] })).toEqual({ ok: false, error: "No expert question is open on this answer, so use Approve." });
    s.sent(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "  ", seen: [] })).toMatchObject({ ok: false });
  });

  it("never closes an answer the expert sent in the minute between page load and the press", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    s.db.update(sme_questions).set({ status: "answered", answer_text: "18%." }).where(eq(sme_questions.sme_question_id, one.q.sme_question_id)).run();
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] })).toEqual({
      ok: false,
      error: "Xena Patel answered while you were approving. Read the answer first.",
    });
    expect(s.status(one.q.sme_question_id)).toBe("answered");
    expect(s.db.select().from(response_items).get()!.status).toBe("needs_domain_review");
  });

  it("refuses as Approve does, and then closes nothing", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    s.db.update(response_items).set({ status: "approved" }).run();
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] })).toEqual({ ok: false, error: "This version is already approved." });
    expect(s.status(one.q.sme_question_id)).toBe("awaiting_response");
    expect(s.linkOf(one.review_id)).toBe("open");
  });

  it("leaves a gate question alone", () => {
    const s = seed();
    const g = s.req(2);
    const a = s.answer(g.requirement_id);
    s.db.insert(requirement_gates).values({ rfp_id: s.rfp_id, requirement_id: g.requirement_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "test", confidence: 0.9 }).run();
    const gate = s.sent(g.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [] })).toMatchObject({ ok: false, error: "No expert question is open on this answer, so use Approve." });
    expect(s.status(gate.q.sme_question_id)).toBe("awaiting_response");
  });

  it("Send back on that version opens each closed question again, as it was, and on the expert's link", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] }).ok).toBe(true);
    expect(sendBack(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "The fee changed." }).ok).toBe(true);
    expect(s.status(one.q.sme_question_id)).toBe("awaiting_response");
    expect(s.linkOf(one.review_id)).toBe("open");
  });

  it("after Send back reopens a question, a later withdrawal for another reason no longer reads as closed by the approval", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] }).ok).toBe(true);
    expect(closedByApproval(s.db, s.rfp_id).has(one.q.sme_question_id)).toBe(true);
    expect(sendBack(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "The fee changed." }).ok).toBe(true);
    s.db.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, one.q.sme_question_id)).run();
    recordEvent(s.db, { correlation_id: "later", rfp_id: s.rfp_id, event_type: "sme_question.withdrawn", actor_type: "user", actor_id: JOANA.actor_id, related_object_type: "sme_question", related_object_id: one.q.sme_question_id, previous_state: "awaiting_response", new_state: "withdrawn", reason: "Asked the wrong person.", metadata: {} });
    expect(closedByApproval(s.db, s.rfp_id).has(one.q.sme_question_id)).toBe(false);
  });

  it("never puts a question back on a link that no longer works: it waits to be sent again, and Send back says so", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] }).ok).toBe(true);
    // Xena's link is stopped in between, so it is never revived.
    expect(stopPage(s.db, { person_id: "p-xena", actor_id: JOANA.actor_id }).ok).toBe(true);
    const back = sendBack(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "The fee changed." });
    expect(back).toMatchObject({ ok: true, needs_sending: ["Xena Patel"] });
    expect(s.status(one.q.sme_question_id)).toBe("approved_for_dispatch");
    expect(s.linkOf(one.review_id)).toBe("revoked");
    const said = s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.drafted")).all().at(-1);
    expect(said?.reason).toBe("The answer was sent back. Xena Patel\u2019s link no longer works, so this question needs sending again.");
  });

  it("tells an expert who answers from an open tab that the question is no longer needed, and records nothing", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] }).ok).toBe(true);
    const r2 = recordExpertAnswer(s.db, { token: entryRef(one.token!, one.review_id), answer_text: "The fee is 18%." });
    expect(r2).toEqual({ ok: false, message: "No longer needed. The answer was approved without this question, so nothing was recorded. Thank you." });
    expect(s.status(one.q.sme_question_id)).toBe("withdrawn");
  });

  it("closes only the questions the person saw: one sent after the dialog opened stays open", () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    const later = s.sent(r.requirement_id);
    expect(approveWithoutExpert(s.db, { response_item_id: a.response_item_id, actor_id: JOANA.actor_id, reason: "On the call", seen: [one.q.sme_question_id] })).toMatchObject({ ok: true, closed: [{ sme_question_id: one.q.sme_question_id }] });
    expect(s.status(later.q.sme_question_id)).toBe("awaiting_response");
    expect(s.linkOf(later.review_id)).toBe("open");
  });
});

describe("the act", () => {
  const ACT = REGISTRY.answer_approve_without_expert as unknown as ActionDef;
  it("is a person's confirm act with a reason they write, whose way back is Send back", () => {
    expect(ACT.class).toBe("confirm");
    expect(ACT.back).toEqual({ act: "answer_send_back" });
    expect(ACT.person?.map((p) => p.name)).toContain("reason");
  });

  it("says who approved and without whose input, with the reason", async () => {
    const s = seed();
    const r = s.req(1);
    const a = s.answer(r.requirement_id);
    const one = s.sent(r.requirement_id);
    // The checks have read these words.
    recordEvent(s.db, { correlation_id: "chk", rfp_id: s.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance", related_object_type: "response_item", related_object_id: a.response_item_id, metadata: {} });
    const at: Principal = { ...JOANA, role: "writer", via: "button", correlation_id: "b5-1" };
    const out = await runAction(ACT, at, { rfp_id: s.rfp_id, requirement_id: r.requirement_id, version: 1, reason: "Nikki confirmed the fee on the call", sme_question_ids: [one.q.sme_question_id], override_reason: null }, { db: s.db });
    expect(out).toMatchObject({ ok: true, message: "Approved by Joana Silva without Xena Patel's input: Nikki confirmed the fee on the call" });
  });
});
