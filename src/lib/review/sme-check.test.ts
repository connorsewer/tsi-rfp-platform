import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { readSmeReply, smeReplyNote } from "./sme-check";
import { recordAnswer } from "./sme";
import { smeView } from "./sme-view";

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };

function seed(withDraft: boolean) {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SME check", issuer_name: "Province", line_of_business: "ARM", lifecycle_state: "domain_review" }).returning().get();
  const requirement = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe MFA.", normalized_requirement: "describe mfa", category: "security", source_label: "Q1" })
    .returning()
    .get();
  const item = withDraft
    ? db
        .insert(response_items)
        .values({ rfp_id: rfp.rfp_id, requirement_id: requirement.requirement_id, response_text: "Privileged access is reviewed quarterly.", confidence_profile: PROFILE })
        .returning()
        .get()
    : null;
  const question = db
    .insert(sme_questions)
    .values({
      rfp_id: rfp.rfp_id,
      requirement_id: requirement.requirement_id,
      response_item_id: item?.response_item_id ?? null,
      domain: "information_security",
      subject: "MFA and access reviews",
      body: "How often is privileged access reviewed?",
      status: "awaiting_response",
    })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, question };
}

function judgeWith(probs: Record<string, number>, seen: { states: Record<string, unknown>[]; questions: JudgeQuestion[][] } = { states: [], questions: [] }): Pick<AiGateway, "judge"> {
  return {
    async judge(state, questions): Promise<JudgeResult> {
      seen.states.push(state);
      seen.questions.push(questions);
      const answers = questions.filter((q) => q.id in probs).map((q) => ({ kind: "noul" as const, id: q.id, probability: probs[q.id] }));
      return { adapter: "typesafe", calibrated: true, answers, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "stub" };
    },
  };
}

describe("readSmeReply (D-037)", () => {
  it("reads the reply against the question and the linked draft", async () => {
    const { db, question } = seed(true);
    const seen = { states: [] as Record<string, unknown>[], questions: [] as JudgeQuestion[][] };
    const read = await readSmeReply(db, judgeWith({ answers: 0.85, contradicts: 0.96 }, seen), question, "Reviewed yearly.", "c1");
    expect(read).toEqual({ answers: 0.85, contradicts: 0.96, calibrated: true });
    expect(seen.states[0]).toMatchObject({ reply: "Reviewed yearly.", draft_answer: "Privileged access is reviewed quarterly." });
    expect(seen.questions[0].map((q) => q.id)).toEqual(["answers", "contradicts"]);
  });

  it("asks only about completeness when the question has no draft", async () => {
    const { db, question } = seed(false);
    const seen = { states: [] as Record<string, unknown>[], questions: [] as JudgeQuestion[][] };
    const read = await readSmeReply(db, judgeWith({ answers: 0.1 }, seen), question, "Let me check.", "c1");
    expect(read).toEqual({ answers: 0.1, contradicts: null, calibrated: true });
    expect(seen.questions[0].map((q) => q.id)).toEqual(["answers"]);
  });

  it("gives no read when the judge is unavailable", async () => {
    const { db, question } = seed(true);
    const read = await readSmeReply(db, { judge: async () => Promise.reject(new Error("down")) }, question, "Yes.", "c1");
    expect(read).toBeNull();
  });
});

describe("smeReplyNote", () => {
  it("says nothing for a complete, consistent reply", () => {
    expect(smeReplyNote({ answers: 0.9, contradicts: 0.1, calibrated: true })).toBeNull();
    expect(smeReplyNote(null)).toBeNull();
  });

  it("puts a contradiction ahead of an incomplete reply", () => {
    expect(smeReplyNote({ answers: 0.2, contradicts: 0.95, calibrated: true })).toMatchObject({ tone: "contradicts" });
  });

  it("suggests a follow-up for an incomplete reply and marks an estimated read", () => {
    const note = smeReplyNote({ answers: 0.09, contradicts: null, calibrated: false });
    expect(note?.tone).toBe("unverified");
    expect(note?.text).toContain("0.09, estimated");
  });
});

it("shows the note in the expert panel once the answer is recorded", () => {
  const { db, rfp_id, question } = seed(true);
  recordAnswer(db, { sme_question_id: question.sme_question_id, answer_text: "Yearly.", actor_id: "nikki.parker", reply_read: { answers: 0.8, contradicts: 0.97, calibrated: true } });
  const row = smeView(db, rfp_id).find((r) => r.id === question.sme_question_id)!;
  expect(row.answer?.note?.tone).toBe("contradicts");
  // Recorded without a read, the panel stays quiet.
  const other = seed(false);
  recordAnswer(other.db, { sme_question_id: other.question.sme_question_id, answer_text: "Yes.", actor_id: "nikki.parker" });
  expect(smeView(other.db, other.rfp_id)[0].answer?.note).toBeNull();
});
