import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { finalQaStatus, questionApproval, signOffFinalQa, startFinalQa } from "./final-qa";
import { authorizeSubmission, confirmNoArtifacts, submissionChecklist } from "./submission";

const NIKKI = "nikki.parker";
const NOTE = "Read every answer against the questionnaire and the pricing appendix.";

/** An RFP in drafting with two questions: the first approved, the second drafted. */
function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "QA RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const [q1, q2] = ["1.01", "1.02"].map((label, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, category: "security", requirement_text: label, normalized_requirement: label }).returning().get(),
  );
  db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 2, source_label: "9.01", category: "instructions", kind: "instruction", requirement_text: "Submit by portal.", normalized_requirement: "x" }).run();
  const done = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, response_text: "Yes.", status: "approved" }).returning().get();
  const open = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, response_text: "Draft.", status: "drafted" }).returning().get();
  // The checks ran on both versions, as they do after every draft.
  for (const { response_item_id } of [done, open]) {
    db.insert(S.workflow_events).values({ correlation_id: "test", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: response_item_id }).run();
  }
  return { db, rfp, q1, q2, open };
}

const approve = (db: Db, response_item_id: string) => db.update(S.response_items).set({ status: "approved" }).where(eq(S.response_items.response_item_id, response_item_id)).run();
const state = (db: Db, rfp_id: string) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state;
const qaEvents = (db: Db) => db.select().from(S.workflow_events).all().filter((e) => e.event_type.startsWith("final_qa."));

describe("finalQaStatus", () => {
  it("is not ready while a question has no approved answer, and says how many", () => {
    const { db, rfp } = seed();
    expect(questionApproval(db, rfp.rfp_id)).toEqual({ questions: 2, unapproved: 1 });
    expect(finalQaStatus(db, rfp.rfp_id)).toEqual({ state: "not_ready", questions: 2, unapproved: 1, reason: "1 of 2 questions has no approved answer." });
  });

  it("uses the checklist's rule: a later unapproved version reopens an approved question", () => {
    const { db, rfp, q1, open } = seed();
    approve(db, open.response_item_id);
    expect(finalQaStatus(db, rfp.rfp_id).state).toBe("ready");
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, version: 2, response_text: "Edited.", status: "needs_domain_review" }).run();
    expect(finalQaStatus(db, rfp.rfp_id)).toMatchObject({ state: "not_ready", unapproved: 1 });
    expect(submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "questions_approved")!.ok).toBe(false);
  });

  it("is not ready before drafting, whatever the approvals say", () => {
    const { db, rfp, open } = seed();
    approve(db, open.response_item_id);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "tier_assigned" }).run();
    expect(finalQaStatus(db, rfp.rfp_id)).toMatchObject({ state: "not_ready", reason: "This RFP is at tier assigned. Final QA starts once drafting has." });
  });
});

describe("startFinalQa", () => {
  it("refuses until every question is approved, and moves nothing", () => {
    const { db, rfp } = seed();
    const r = startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI });
    expect(r.ok === false && r.error).toBe("1 of 2 questions has no approved answer. Final QA starts when every question is approved.");
    expect(state(db, rfp.rfp_id)).toBe("drafting");
    expect(qaEvents(db)).toHaveLength(0);
  });

  it("needs a person", () => {
    const { db, rfp, open } = seed();
    approve(db, open.response_item_id);
    expect(startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: "  " }).ok).toBe(false);
  });

  it("moves the RFP to final_qa and records who started it", () => {
    const { db, rfp, open } = seed();
    approve(db, open.response_item_id);
    const r = startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI });
    expect(r.ok && r.status).toMatchObject({ state: "in_qa", started_by: NIKKI });
    expect(state(db, rfp.rfp_id)).toBe("final_qa");
    expect(qaEvents(db)).toEqual([
      expect.objectContaining({ event_type: "final_qa.started", actor_id: NIKKI, actor_type: "user", previous_state: "drafting", new_state: "final_qa", related_object_id: rfp.rfp_id, metadata: { questions: 2 } }),
    ]);
    expect(startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI })).toEqual({ ok: false, error: "Final QA has already started." });
  });
});

describe("signOffFinalQa", () => {
  function inQa() {
    const s = seed();
    approve(s.db, s.open.response_item_id);
    const r = startFinalQa(s.db, { rfp_id: s.rfp.rfp_id, started_by: NIKKI });
    if (!r.ok) throw new Error(r.error);
    return s;
  }

  it("needs a person and a note, and only happens in final QA", () => {
    const { db, rfp, open } = seed();
    approve(db, open.response_item_id);
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE }).ok).toBe(false);
    startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI });
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: " " }).ok).toBe(false);
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: "", note: NOTE }).ok).toBe(false);
    expect(qaEvents(db).map((e) => e.event_type)).toEqual(["final_qa.started"]);
  });

  it("records the sign-off with its note and leaves the RFP at final_qa", () => {
    const { db, rfp } = inQa();
    const r = signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: "joanna.budish", note: NOTE });
    expect(r.ok && r.status).toMatchObject({ state: "signed_off", started_by: NIKKI, signed_off_by: "joanna.budish", note: NOTE });
    expect(state(db, rfp.rfp_id)).toBe("final_qa");
    expect(qaEvents(db).at(-1)).toMatchObject({ event_type: "final_qa.signed_off", actor_id: "joanna.budish", actor_type: "user", previous_state: "final_qa", new_state: "final_qa", reason: NOTE });
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE })).toEqual({ ok: false, error: "Final QA is already signed off." });
  });

  it("waits while an answer edited during QA is unapproved", () => {
    const { db, rfp, q1 } = inQa();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, version: 2, response_text: "Edited in QA.", status: "needs_domain_review" }).run();
    const r = signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE });
    expect(r.ok === false && r.error).toBe("1 of 2 questions lost its approval during final QA. Approve it again, then sign off.");
  });
});

describe("the checklist's final QA item", () => {
  it("blocks authorization without a condition until final QA is signed off", () => {
    const { db, rfp } = seed();
    db.insert(S.package_items).values([
      { rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "pricing.xlsx", normalized_display_name: "Pricing", document_type: "pricing_form", captured_by: "test", storage_reference: "unused" },
      { rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "form.pdf", normalized_display_name: "Form", document_type: "submission_form", captured_by: "test", storage_reference: "unused" },
    ]).run();
    const input = { rfp_id: rfp.rfp_id, authorized_by: NIKKI, submission_method: "portal" as const, package_version: "v1", conditions: [] as string[] };
    const item = () => submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "final_qa")!;
    confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: NIKKI, note: "The solicitation asks for the response only." });

    expect(item()).toMatchObject({ label: "Final QA is signed off", ok: false, blocking: true });
    expect(item().detail).toBe("Final QA can't start yet. 1 of 2 questions has no approved answer.");

    approve(db, db.select().from(S.response_items).all().find((r) => r.status === "drafted")!.response_item_id);
    expect(item().detail).toBe("Every question is approved. Final QA hasn't started.");
    startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI });
    expect(item().detail).toBe(`Final QA started by ${NIKKI}. It needs a sign-off.`);
    const refused = authorizeSubmission(db, input);
    expect(refused.ok === false && refused.error).toBe("1 item is not met: final qa is signed off. Record a condition explaining why you are authorizing anyway.");

    signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE });
    expect(item().ok).toBe(true);
    expect(authorizeSubmission(db, input).ok).toBe(true);
    expect(state(db, rfp.rfp_id)).toBe("submission_ready");
    // Still signed off after authorization moves the RFP on.
    expect(finalQaStatus(db, rfp.rfp_id).state).toBe("signed_off");
  });
});
