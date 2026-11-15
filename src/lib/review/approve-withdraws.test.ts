import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { seedPeople } from "@/test/people";
import { recordEvent } from "@/lib/domain/events";
import { requirement_gates, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { approveResponse, sendBack } from "./states";

/**
 * D-456 (Nikki, Nov 9). Approving an answer withdraws the expert questions Signet drafted for that
 * question and nobody has sent or touched: the answer no longer waits on them. A question a person
 * drafted, sent, or worked on stays, and so does a gate question or one inside an expert document.
 */

function seed() {
  const db: Db = openDb(":memory:");
  seedPeople(db, "person-nikki"); // she acts as a person here (D-447)
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Withdraw test", issuer_name: "City of Testing", line_of_business: "ARM", lifecycle_state: "domain_review", submission_deadline: "2099-01-01T00:00:00.000Z" })
    .returning()
    .get();
  const req = (ordinal: number) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `Requirement ${ordinal}`, normalized_requirement: `requirement ${ordinal}`, category: "operations", source_label: `Q${ordinal}` })
      .returning()
      .get();
  const answer = (requirement_id: string, version = 1) =>
    db
      .insert(response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id, version, response_text: "TSI answers this.", status: "needs_domain_review", governance_flags: [], source_reference_ids: [] })
      .returning()
      .get();
  const ask = (opts: { requirement_id: string; response_item_id?: string; by?: "system" | "user"; status?: "pending_dispatch_approval" | "awaiting_response"; expert_document_id?: string }) => {
    const q = db
      .insert(sme_questions)
      .values({
        rfp_id: rfp.rfp_id,
        requirement_id: opts.requirement_id,
        response_item_id: opts.response_item_id ?? null,
        domain: "operations",
        subject: "A fact we could not find",
        body: "Please tell us.",
        status: opts.status ?? "pending_dispatch_approval",
        expert_document_id: opts.expert_document_id ?? null,
      })
      .returning()
      .get();
    recordEvent(db, {
      correlation_id: `sme-${q.sme_question_id}`,
      rfp_id: rfp.rfp_id,
      event_type: "sme_question.drafted",
      actor_type: opts.by ?? "system",
      actor_id: opts.by === "user" ? "person-nikki" : "review.draftSmeQuestion",
      previous_state: "draft",
      new_state: "pending_dispatch_approval",
      related_object_type: "sme_question",
      related_object_id: q.sme_question_id,
      metadata: {},
    });
    return q;
  };
  const status = (id: string) => db.select({ s: sme_questions.status }).from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()?.s;
  return { db, rfp_id: rfp.rfp_id, req, answer, ask, status };
}

describe("approving an answer (D-456)", () => {
  it("withdraws the unsent expert questions Signet drafted for that question, and only those", () => {
    const { db, req, answer, ask, status } = seed();
    const r = req(1);
    const other = req(2);
    const v1 = answer(r.requirement_id, 1);
    const v2 = answer(r.requirement_id, 2);

    const signetOnV1 = ask({ requirement_id: r.requirement_id, response_item_id: v1.response_item_id });
    const personDrafted = ask({ requirement_id: r.requirement_id, by: "user" });
    const sent = ask({ requirement_id: r.requirement_id, status: "awaiting_response" });
    const inDocument = ask({ requirement_id: r.requirement_id, expert_document_id: "doc-1" });
    const otherQuestion = ask({ requirement_id: other.requirement_id });

    const approved = approveResponse(db, { response_item_id: v2.response_item_id, actor_id: "person-nikki" });
    expect(approved.ok).toBe(true);

    expect(status(signetOnV1.sme_question_id)).toBe("withdrawn");
    expect(status(personDrafted.sme_question_id)).toBe("pending_dispatch_approval");
    expect(status(sent.sme_question_id)).toBe("awaiting_response");
    expect(status(inDocument.sme_question_id)).toBe("pending_dispatch_approval");
    expect(status(otherQuestion.sme_question_id)).toBe("pending_dispatch_approval");

    const event = db.select().from(workflow_events).where(and(eq(workflow_events.event_type, "sme_question.withdrawn"), eq(workflow_events.related_object_id, signetOnV1.sme_question_id))).get();
    expect(event).toMatchObject({ actor_type: "user", actor_id: "person-nikki", previous_state: "pending_dispatch_approval", new_state: "withdrawn" });
    expect(event?.metadata).toMatchObject({ reason: "answer_approved", response_item_id: v2.response_item_id });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.withdrawn")).all()).toHaveLength(1);
  });

  it("keeps a Signet question a person has worked on since, and a gate question", () => {
    const { db, rfp_id, req, answer, ask, status } = seed();
    const r = req(1);
    const item = answer(r.requirement_id);
    const touched = ask({ requirement_id: r.requirement_id });
    recordEvent(db, {
      correlation_id: `sme-${touched.sme_question_id}`,
      rfp_id,
      event_type: "sme_question.due_changed",
      actor_type: "user",
      actor_id: "person-nikki",
      previous_state: "pending_dispatch_approval",
      new_state: "pending_dispatch_approval",
      related_object_type: "sme_question",
      related_object_id: touched.sme_question_id,
      metadata: {},
    });

    const g = req(2);
    const gateItem = answer(g.requirement_id);
    db.insert(requirement_gates)
      .values({ rfp_id, requirement_id: g.requirement_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "test", confidence: 0.9 })
      .run();
    const gateQuestion = ask({ requirement_id: g.requirement_id });

    expect(approveResponse(db, { response_item_id: item.response_item_id, actor_id: "person-nikki" }).ok).toBe(true);
    expect(approveResponse(db, { response_item_id: gateItem.response_item_id, actor_id: "person-nikki" }).ok).toBe(true);
    expect(status(touched.sme_question_id)).toBe("pending_dispatch_approval");
    expect(status(gateQuestion.sme_question_id)).toBe("pending_dispatch_approval");
  });

  it("withdraws nothing when Approve refuses", () => {
    const { db, req, answer, ask, status } = seed();
    const r = req(1);
    const v1 = answer(r.requirement_id, 1);
    answer(r.requirement_id, 2);
    const q = ask({ requirement_id: r.requirement_id, response_item_id: v1.response_item_id });

    expect(approveResponse(db, { response_item_id: v1.response_item_id, actor_id: "person-nikki" }).ok).toBe(false);
    expect(status(q.sme_question_id)).toBe("pending_dispatch_approval");
  });

  it("Send back is approval's way back: the questions it withdrew wait to be sent again", () => {
    const { db, req, answer, ask, status } = seed();
    const r = req(1);
    const item = answer(r.requirement_id);
    const q = ask({ requirement_id: r.requirement_id, response_item_id: item.response_item_id });
    expect(approveResponse(db, { response_item_id: item.response_item_id, actor_id: "person-nikki" }).ok).toBe(true);
    expect(status(q.sme_question_id)).toBe("withdrawn");

    expect(sendBack(db, { response_item_id: item.response_item_id, actor_id: "person-nikki", reason: "The expert should confirm the volume." }).ok).toBe(true);
    expect(status(q.sme_question_id)).toBe("pending_dispatch_approval");
    const withdrawn = db.select().from(workflow_events).where(and(eq(workflow_events.event_type, "sme_question.withdrawn"), eq(workflow_events.related_object_id, q.sme_question_id))).get();
    const back = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, q.sme_question_id)).all().at(-1);
    expect(back).toMatchObject({ event_type: "sme_question.drafted", actor_type: "user", actor_id: "person-nikki", previous_state: "withdrawn", new_state: "pending_dispatch_approval" });
    expect(back?.metadata).toMatchObject({ reverses: withdrawn?.event_id, reverses_type: "sme_question.withdrawn", reason: "answer_sent_back" });

    // Approving again leaves it: a person brought it back.
    const v2 = answer(r.requirement_id, 2);
    expect(approveResponse(db, { response_item_id: v2.response_item_id, actor_id: "person-nikki" }).ok).toBe(true);
    expect(status(q.sme_question_id)).toBe("pending_dispatch_approval");
  });

  it("Send back restores only what that approval withdrew, and nothing a person withdrew", () => {
    const { db, rfp_id, req, answer, ask, status } = seed();
    const r = req(1);
    const item = answer(r.requirement_id);
    const byHand = ask({ requirement_id: r.requirement_id, response_item_id: item.response_item_id });
    db.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, byHand.sme_question_id)).run();
    recordEvent(db, {
      correlation_id: `sme-${byHand.sme_question_id}`,
      rfp_id,
      event_type: "sme_question.withdrawn",
      actor_type: "user",
      actor_id: "person-nikki",
      previous_state: "pending_dispatch_approval",
      new_state: "withdrawn",
      related_object_type: "sme_question",
      related_object_id: byHand.sme_question_id,
      metadata: {},
    });
    expect(approveResponse(db, { response_item_id: item.response_item_id, actor_id: "person-nikki" }).ok).toBe(true);
    expect(sendBack(db, { response_item_id: item.response_item_id, actor_id: "person-nikki", reason: "Needs a source." }).ok).toBe(true);
    expect(status(byHand.sme_question_id)).toBe("withdrawn");
  });
});
