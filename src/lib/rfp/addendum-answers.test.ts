import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { AiGateway, AiTask } from "@/lib/ai-gateway/contracts";
import { dropAddendumAnswer, openAddendumAnswers, readAddendumAnswers, recordAddendumAnswer } from "./addendum-answers";
import { askBuyer, buyerQa, markBuyerQuestionsSent } from "./buyer-questions";

const NIKKI = "nikki.parker";
const ADDENDUM = "Addendum 3: Responses to bidder questions. Q1: How many accounts are placed each month? A1: About 4,000 accounts are placed each month. Q2: Is on-site staff required? A2: No, all work may be performed remotely.";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI" }).returning().get();
  const file = (name: string, at: string, body: string) => {
    const item = db
      .insert(S.package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, downloaded_or_captured_at: at, captured_by: NIKKI, storage_reference: name })
      .returning()
      .get();
    db.insert(S.document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "2", text: body, char_count: body.length }).run();
    return item;
  };
  file("RFP.pdf", "2026-09-01T12:00:00.000Z", "4.03 Describe your staffing.");
  const staffing = db
    .insert(S.requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your staffing.", normalized_requirement: "Describe your staffing.", category: "operations", kind: "question", source_label: "4.03", created_at: "2026-09-02T12:00:00.000Z" })
    .returning()
    .get();
  const asked = askBuyer(db, { rfp_id: rfp.rfp_id, text: "What is the monthly placement volume?", actor_id: NIKKI });
  if (!asked.ok || !asked.id) throw new Error("seed");
  markBuyerQuestionsSent(db, { rfp_id: rfp.rfp_id, ids: [asked.id], actor_id: NIKKI });
  const addendum = file("Addendum 3.pdf", "2026-09-20T12:00:00.000Z", ADDENDUM);
  const dates = file("Addendum 4.pdf", "2026-09-21T12:00:00.000Z", "The submission deadline moves to October 3.");
  return { db, rfp_id: rfp.rfp_id, staffing, asked: asked.id, addendum, dates };
}

function reader(answers: unknown[], answersLogged?: number): AiGateway & { inputs: unknown[] } {
  const g = {
    inputs: [] as unknown[],
    async generate<I, O>(task: AiTask<I, O>, input: I) {
      g.inputs.push(input);
      return { ai_run_id: `stub-${g.inputs.length}`, output: { status: "ok", failure: null, result: { answers } } as O, provenance: { task_id: task.id } as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } };
    },
    async judge() {
      if (answersLogged === undefined) throw new Error("no judge here");
      return { adapter: "typesafe" as const, calibrated: true, answers: [{ kind: "noul" as const, id: "answers_logged", probability: answersLogged }], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "j" };
    },
  };
  return g;
}

const volume = { question: "How many accounts are placed each month?", answer: "About 4,000 accounts are placed each month.", locator: "2", quote: "About 4,000 accounts are placed each month.", answers_logged: "Q1", about: null };
const onsite = { question: "Is on-site staff required?", answer: "No, all work may be performed remotely.", locator: "2", quote: "all work may be performed  remotely", answers_logged: null, about: "4.03" };

describe("answers in a Q&A addendum (AG-14)", () => {
  it("reads an addendum once, matches TSI's question, and keeps only answers the file prints", async () => {
    const { db, rfp_id, asked, staffing, addendum, dates } = seed();
    const invented = { ...onsite, question: "Is there a pricing form?", answer: "Yes.", quote: "Use Form P-2.", about: null };
    const gateway = reader([volume, onsite, invented]);
    expect(await readAddendumAnswers(db, gateway, rfp_id, [addendum.package_item_id, dates.package_item_id], "c")).toBe(1);
    // The date-only addendum never reaches the model, and the logged question goes in by reference.
    expect(gateway.inputs).toHaveLength(1);
    expect(JSON.stringify(gateway.inputs[0])).toContain("monthly placement volume");

    const open = openAddendumAnswers(db, rfp_id);
    expect(open.map((a) => [a.question, a.buyer_question_id, a.requirement_id, a.locator])).toEqual([
      [volume.question, asked, null, "2"],
      [onsite.question, null, staffing.requirement_id, "2"],
    ]);

    expect(open[0].logged_question).toBe("What is the monthly placement volume?");
    // Nothing is recorded until a person does it.
    expect(buyerQa(db, rfp_id).answered).toHaveLength(0);
    expect(await readAddendumAnswers(db, gateway, rfp_id, [addendum.package_item_id], "c")).toBe(0);
  });

  it("keeps the link to TSI's question only when Jev reads the answer as answering it (Jev audit step 9)", async () => {
    const { db, rfp_id, addendum } = seed();
    await readAddendumAnswers(db, reader([volume], 0.2), rfp_id, [addendum.package_item_id], "c");
    expect(openAddendumAnswers(db, rfp_id).map((a) => a.buyer_question_id)).toEqual([null]);
    const again = seed();
    await readAddendumAnswers(again.db, reader([volume], 0.9), again.rfp_id, [again.addendum.package_item_id], "c");
    expect(openAddendumAnswers(again.db, again.rfp_id).map((a) => a.buyer_question_id)).toEqual([again.asked]);
  });

  it("records an answer against TSI's question, adds another bidder's to the log, and drops what a person drops", async () => {
    const { db, rfp_id, asked, addendum } = seed();
    await readAddendumAnswers(db, reader([volume, onsite]), rfp_id, [addendum.package_item_id], "c");
    const [mine, theirs] = openAddendumAnswers(db, rfp_id);

    expect(recordAddendumAnswer(db, { rfp_id, key: mine.key, answer: "About 4,000 a month.", actor_id: NIKKI })).toMatchObject({ ok: true, message: "Answer recorded." });
    const q = db.select().from(S.buyer_questions).where(eq(S.buyer_questions.buyer_question_id, asked)).get()!;
    expect([q.status, q.answer_text, q.answer_package_item_id]).toEqual(["answered", "About 4,000 a month.", addendum.package_item_id]);
    const ev = db.select().from(S.workflow_events).all().find((e) => e.event_type === "buyer_question.answered")!;
    expect(ev.metadata).toMatchObject({ addendum_answer: mine.key, locator: "2", quote: volume.quote });

    expect(recordAddendumAnswer(db, { rfp_id, key: theirs.key, actor_id: NIKKI })).toMatchObject({ ok: true, message: "Question and answer added to the log." });
    expect(buyerQa(db, rfp_id).answered.map((x) => [x.question_text, x.label, x.source_name])).toEqual(
      expect.arrayContaining([[onsite.question, "4.03", "Addendum 3.pdf"]]),
    );
    expect(openAddendumAnswers(db, rfp_id)).toHaveLength(0);
    expect(recordAddendumAnswer(db, { rfp_id, key: theirs.key, actor_id: NIKKI }).ok).toBe(false);
  });

  it("drops a suggestion, and one whose question was answered by hand leaves the list", async () => {
    const { db, rfp_id, addendum } = seed();
    await readAddendumAnswers(db, reader([volume, onsite]), rfp_id, [addendum.package_item_id], "c");
    const [mine, theirs] = openAddendumAnswers(db, rfp_id);
    expect(dropAddendumAnswer(db, { rfp_id, key: theirs.key, actor_id: NIKKI }).ok).toBe(true);
    expect(openAddendumAnswers(db, rfp_id).map((a) => a.key)).toEqual([mine.key]);
    db.update(S.buyer_questions).set({ status: "answered" }).where(eq(S.buyer_questions.buyer_question_id, mine.buyer_question_id!)).run();
    expect(openAddendumAnswers(db, rfp_id)).toHaveLength(0);
  });
});
