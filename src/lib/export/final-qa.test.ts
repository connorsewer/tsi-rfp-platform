import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { doneCounts } from "@/lib/review/question-done";
import { finalQaStatus, questionsNotDrafted, signOffFinalQa, startFinalQa } from "./final-qa";
import { authorizeSubmission, confirmNoArtifacts, submissionChecklist } from "./submission";
import { confirmStageChecks, stageStatus } from "@/lib/ingest/stage-checks";

afterEach(() => vi.unstubAllEnvs());

const NIKKI = "nikki.parker";
const NOTE = "Read every answer against the questionnaire and the pricing appendix.";

/** D-151: every stage's portal checks confirmed, so the gates under test are the only ones in the way. */
const ALL_CHECKS = {
  portal_name: "Testing portal",
  downloadable_files_checked: true,
  questionnaire_sections_checked: true,
  upload_sections_checked: true,
  q_and_a_checked: true,
  addenda_checked: true,
  submission_instructions_checked: true,
  non_downloadable_content_captured: true,
  hidden_tabs_or_sections_checked: true,
  character_limits_checked: true,
  package_complete: true,
  attested_by: "nikki.parker",
  attested_at: "2026-09-01T00:00:00.000Z",
};

/** An RFP in drafting with two questions: the first approved, the second drafted. */
function seed(opts: { checks?: boolean } = {}) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "QA RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  if (opts.checks !== false) db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, ...ALL_CHECKS }).run();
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

describe("questionsNotDrafted", () => {
  it("counts only questions with no draft, so a drafted but unapproved one goes to To approve, not Draft", () => {
    const { db, rfp } = seed();
    expect(questionsNotDrafted(db, rfp.rfp_id)).toBe(0);
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 3, source_label: "1.03", category: "security", requirement_text: "1.03", normalized_requirement: "1.03" }).run();
    const started = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 4, source_label: "1.04", category: "security", requirement_text: "1.04", normalized_requirement: "1.04" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: started.requirement_id, response_text: "", status: "not_started" }).run();
    expect(questionsNotDrafted(db, rfp.rfp_id)).toBe(2);
  });
});

describe("finalQaStatus", () => {
  it("is not ready while a question has no approved answer, and says how many", () => {
    const { db, rfp } = seed();
    expect(doneCounts(db, rfp.rfp_id)).toMatchObject({ questions: 2, done: 1 });
    expect(finalQaStatus(db, rfp.rfp_id)).toEqual({ state: "not_ready", questions: 2, notDone: 1, reason: "1 of 2 questions is not done yet." });
  });

  it("uses the checklist's rule: a later unapproved version reopens an approved question", () => {
    const { db, rfp, q1, open } = seed();
    approve(db, open.response_item_id);
    expect(finalQaStatus(db, rfp.rfp_id).state).toBe("ready");
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, version: 2, response_text: "Edited.", status: "needs_domain_review" }).run();
    expect(finalQaStatus(db, rfp.rfp_id)).toMatchObject({ state: "not_ready", notDone: 1 });
    expect(submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "questions_approved")!.ok).toBe(false);
  });

  it("is not ready before drafting, whatever the approvals say", () => {
    const { db, rfp, open } = seed();
    approve(db, open.response_item_id);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "tier_assigned" }).run();
    expect(finalQaStatus(db, rfp.rfp_id)).toMatchObject({ state: "not_ready", reason: "This RFP is in Plan & assign. Final QA starts once drafting has." });
  });
});

describe("startFinalQa", () => {
  it("refuses until every question is done, and moves nothing", () => {
    const { db, rfp } = seed();
    const r = startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI });
    expect(r.ok === false && r.error).toBe("1 of 2 questions is not done yet. Final QA starts when every question is done.");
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
    // The old way (FINAL_QA_START=press): a person starts final QA, and the start and the sign-off check. D-528's way is in final-qa-start.test.ts.
    vi.stubEnv("FINAL_QA_START", "press");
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
    expect(r.ok === false && r.error).toBe("1 of 2 questions is no longer done: an answer changed or a file came off during final QA. Approve or attach it again, then sign off.");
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
    expect(item().detail).toBe("Final QA cannot start yet. 1 of 2 questions is not done yet.");

    approve(db, db.select().from(S.response_items).all().find((r) => r.status === "drafted")!.response_item_id);
    expect(item().detail).toBe("Every question is done. Final QA has not started.");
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

describe("the stage checks as gates (D-151)", () => {
  it("refuses to start final QA until the Draft checks are confirmed, and to sign off until the Review checks are", () => {
    // The old way (FINAL_QA_START=press): a person starts final QA, and the start and the sign-off check. D-528's way is in final-qa-start.test.ts.
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp, open } = seed({ checks: false });
    approve(db, open.response_item_id);
    const start = startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI });
    expect(start.ok === false && start.error).toBe("Confirm the Draft checks before starting final QA: Questionnaire sections reviewed, Upload sections reviewed.");
    expect(state(db, rfp.rfp_id)).toBe("drafting");

    const draft = confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "draft", keys: ["questionnaire_sections_checked", "upload_sections_checked"], notes: { upload_sections_checked: "Three upload slots, all PDFs." }, actor_id: NIKKI });
    expect(draft.ok && draft.status.met).toBe(true);
    expect(draft.ok && draft.status.checks.find((c) => c.key === "upload_sections_checked")).toMatchObject({ done: true, by: NIKKI, note: "Three upload slots, all PDFs." });
    expect(startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI }).ok).toBe(true);

    const refused = signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE });
    expect(refused.ok === false && refused.error).toMatch(/^Confirm the Review checks before signing off final QA: Q&A reviewed, Addenda reviewed/);
    confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "review", keys: ["q_and_a_checked", "addenda_checked", "non_downloadable_content_captured", "hidden_tabs_or_sections_checked", "character_limits_checked"], notes: { q_and_a_checked: "No Q&A posted yet" }, actor_id: NIKKI });
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE }).ok).toBe(true);
  });

  it("skips the portal-only checks, as not applicable, when the RFP is submitted by email", () => {
    const { db, rfp, open } = seed({ checks: false });
    db.update(S.rfp_opportunities).set({ submission_method: ["email"] }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    approve(db, open.response_item_id);
    expect(stageStatus(db, rfp.rfp_id, "draft")).toMatchObject({ portal: false, met: true });
    expect(startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: NIKKI }).ok).toBe(true);

    const review = stageStatus(db, rfp.rfp_id, "review");
    expect(review.open.map((c) => c.key)).toEqual(["q_and_a_checked", "addenda_checked"]);
    expect(review.checks.filter((c) => c.not_applicable).map((c) => c.key)).toEqual(["non_downloadable_content_captured", "hidden_tabs_or_sections_checked", "character_limits_checked"]);
    confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "review", keys: ["q_and_a_checked", "addenda_checked"], actor_id: NIKKI });
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: NIKKI, note: NOTE }).ok).toBe(true);
  });

  it("records a check only for its own stage, by a named person, on an open RFP", () => {
    const { db, rfp } = seed({ checks: false });
    expect(confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "triage", keys: ["downloadable_files_checked"], actor_id: NIKKI }).ok).toBe(false);
    expect(confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "draft", keys: ["q_and_a_checked"], actor_id: NIKKI }).ok).toBe(false);
    expect(confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "draft", keys: ["upload_sections_checked"], actor_id: " " }).ok).toBe(false);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(confirmStageChecks(db, { rfp_id: rfp.rfp_id, stage: "draft", keys: ["upload_sections_checked"], actor_id: NIKKI }).ok).toBe(false);
    expect(db.select().from(S.portal_checklists).all()).toHaveLength(0);
  });
});

describe("a best guess's blank (D-423)", () => {
  it("stops the bid on its own line, and leaves the soft blanks line alone", () => {
    const { db, rfp, open } = seed();
    db.update(S.response_items)
      .set({ response_text: "Draft.\n\n# Reports\n\nWeekly report: [To confirm: Is a weekly report sent?] Fee: [To confirm: Is there a fee?]" })
      .where(eq(S.response_items.response_item_id, open.response_item_id))
      .run();
    const item = (key: string) => submissionChecklist(db, rfp.rfp_id).find((i) => i.key === key)!;
    expect(item("no_guess_blanks")).toMatchObject({ ok: false, blocking: true, detail: "Fill or remove these blanks before the bid goes out: 1.02 (2 blanks)." });
    expect(item("no_blanks").ok).toBe(true);
    db.update(S.response_items).set({ response_text: "Draft.\n\n# Reports\n\nA weekly report is sent." }).where(eq(S.response_items.response_item_id, open.response_item_id)).run();
    expect(item("no_guess_blanks")).toMatchObject({ ok: true, detail: "Every blank to confirm is filled or removed." });
  });
});
