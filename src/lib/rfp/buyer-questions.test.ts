import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { BuyerRef } from "@/lib/extract/row-name";
import { askBuyer, buyerQa, buyerQuestionsFor, editBuyerQuestion, markBuyerQuestionsSent, questionsToSend, recordBuyerAnswer, withdrawBuyerQuestion } from "./buyer-questions";

const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "SGI", issuer_name: "SGI", submission_deadline: "2026-10-09T21:00:00.000Z", questions_deadline: "2026-09-30T21:00:00.000Z" })
    .returning()
    .get();
  const reqs = ["3.04", "3.05"].map((l, i) =>
    db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: `q ${l}`, normalized_requirement: l, category: "security", source_label: l, created_at: "2026-09-02T12:00:00.000Z" })
      .returning()
      .get(),
  );
  const draft = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, response_text: "t", status: "drafted" }).returning().get();
  const addendum = db
    .insert(S.package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Addendum 1.pdf", normalized_display_name: "Addendum 1.pdf", downloaded_or_captured_at: "2026-09-20T12:00:00.000Z", captured_by: NIKKI, storage_reference: "a1" })
    .returning()
    .get();
  return { db, rfp, reqs, draft, addendum };
}

const types = (db: ReturnType<typeof openDb>) => db.select({ t: S.workflow_events.event_type }).from(S.workflow_events).orderBy(S.workflow_events.sequence).all().map((e) => e.t);

describe("buyer questions (D-102)", () => {
  it("writes, edits, sends and answers a question, with an event for each step", () => {
    const { db, rfp, reqs } = seed();
    const asked = askBuyer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, text: "  Is MFA required for service accounts?  ", actor_id: NIKKI });
    expect(asked.ok).toBe(true);
    const id = (asked as { id: string }).id;
    expect(editBuyerQuestion(db, { rfp_id: rfp.rfp_id, id, text: "Is MFA required for service accounts too?", actor_id: NIKKI }).ok).toBe(true);

    let qa = buyerQa(db, rfp.rfp_id);
    expect(qa.drafts.map((q) => [q.label, q.question_text])).toEqual([["3.04", "Is MFA required for service accounts too?"]]);
    expect(qa.questions_deadline).toBe("2026-09-30T21:00:00.000Z");

    expect(markBuyerQuestionsSent(db, { rfp_id: rfp.rfp_id, ids: [id], actor_id: NIKKI }).ok).toBe(true);
    // Sent wording is what the buyer has.
    expect(editBuyerQuestion(db, { rfp_id: rfp.rfp_id, id, text: "Changed", actor_id: NIKKI }).ok).toBe(false);
    qa = buyerQa(db, rfp.rfp_id);
    expect(qa.sent.map((q) => q.sent_by)).toEqual([NIKKI]);

    expect(recordBuyerAnswer(db, { rfp_id: rfp.rfp_id, id, answer: "Yes, all accounts.", actor_id: NIKKI }).ok).toBe(true);
    qa = buyerQa(db, rfp.rfp_id);
    expect(qa.answered.map((q) => q.answer_text)).toEqual(["Yes, all accounts."]);
    expect(types(db)).toEqual(["buyer_question.drafted", "buyer_question.edited", "buyer_question.sent", "buyer_question.answered"]);
  });

  it("refuses an empty question, an unnamed person and a requirement from another RFP", () => {
    const { db, rfp, reqs } = seed();
    expect(askBuyer(db, { rfp_id: rfp.rfp_id, text: "  ", actor_id: NIKKI }).ok).toBe(false);
    expect(askBuyer(db, { rfp_id: rfp.rfp_id, text: "Q?", actor_id: " " }).ok).toBe(false);
    const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other" }).returning().get();
    expect(askBuyer(db, { rfp_id: other.rfp_id, requirement_id: reqs[0].requirement_id, text: "Q?", actor_id: NIKKI }).ok).toBe(false);
    // A general question needs no requirement.
    expect(askBuyer(db, { rfp_id: rfp.rfp_id, text: "Is a bid bond required?", actor_id: NIKKI }).ok).toBe(true);
  });

  it("sends a drafted answer back when the buyer's answer changes its question, and names the addendum", () => {
    const { db, rfp, reqs, draft, addendum } = seed();
    const { id } = askBuyer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, text: "MFA for service accounts?", actor_id: NIKKI }) as { id: string };
    expect(buyerQuestionsFor(db, rfp.rfp_id, reqs[0].requirement_id)[0].drafted_response_item_id).toBe(draft.response_item_id);
    const r = recordBuyerAnswer(db, { rfp_id: rfp.rfp_id, id, answer: "Yes.", package_item_id: addendum.package_item_id, send_back: true, actor_id: NIKKI });
    expect(r.message).toMatch(/went back/);
    const after = db.select().from(S.response_items).where(eq(S.response_items.response_item_id, draft.response_item_id)).get()!;
    expect(after.status).toBe("needs_source");
    const q = buyerQuestionsFor(db, rfp.rfp_id, reqs[0].requirement_id)[0];
    expect(q.source_name).toBe("Addendum 1.pdf");
    // Answered without being marked sent: it went out some other way, so it counts as sent.
    expect(q.sent_by).toBe(NIKKI);
  });

  it("drops a question but keeps it on the record, and never drops an answered one", () => {
    const { db, rfp } = seed();
    const a = askBuyer(db, { rfp_id: rfp.rfp_id, text: "One?", actor_id: NIKKI }) as { id: string };
    const b = askBuyer(db, { rfp_id: rfp.rfp_id, text: "Two?", actor_id: NIKKI }) as { id: string };
    expect(withdrawBuyerQuestion(db, { rfp_id: rfp.rfp_id, id: a.id, actor_id: NIKKI }).ok).toBe(true);
    recordBuyerAnswer(db, { rfp_id: rfp.rfp_id, id: b.id, answer: "Yes", actor_id: NIKKI });
    expect(withdrawBuyerQuestion(db, { rfp_id: rfp.rfp_id, id: b.id, actor_id: NIKKI }).ok).toBe(false);
    const qa = buyerQa(db, rfp.rfp_id);
    expect(qa.withdrawn).toBe(1);
    expect(qa.drafts).toHaveLength(0);
    expect(db.select().from(S.buyer_questions).all()).toHaveLength(2);
  });

  it("lists addenda with who checked them", () => {
    const { db, rfp, addendum } = seed();
    expect(buyerQa(db, rfp.rfp_id).addenda.map((a) => [a.name, a.checked])).toEqual([["Addendum 1.pdf", null]]);
    db.insert(S.workflow_events)
      .values({ correlation_id: "c", rfp_id: rfp.rfp_id, event_type: "package_item.addendum_checked", actor_type: "user", actor_id: NIKKI, related_object_type: "package_item", related_object_id: addendum.package_item_id, metadata: {} })
      .run();
    expect(buyerQa(db, rfp.rfp_id).addenda[0].checked?.by).toBe(NIKKI);
  });

  it("writes the drafts as one numbered list to paste", () => {
    expect(
      questionsToSend(
        [
          { buyer_ref: "3.04" as BuyerRef, question_text: "Is MFA required\nfor service accounts?" },
          { buyer_ref: null, question_text: "Is a bid bond required?" },
        ],
        "SGI Managed Services",
      ),
    ).toBe("Questions regarding SGI Managed Services\n1. Regarding question 3.04: Is MFA required for service accounts?\n2. Is a bid bond required?");
  });
});
