import { and, desc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { contextInput, runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { actWay } from "@/lib/ask/acts";
import { ASK_FIXTURE_NOW, principalFor, seedAskFixture, type AskFixture } from "@/lib/ask/eval/fixture";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordOutcome } from "./submission";
import { PLACE_KIND } from "./compliance-suggest";
import { READ_KIND } from "./response-read";

// Submit (Final QA, the matrix, the outcome), the debrief and Fields, defined once.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const ASK: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.t1" };
const BUTTON: Principal = { ...ASK, via: "button", correlation_id: "b-1" };
type Name = keyof typeof REGISTRY;
const def = (name: Name) => REGISTRY[name] as unknown as ActionDef;
const preview = (db: Db, name: Name, input: Record<string, unknown>) => def(name).preview!(input, { db, principal: ASK });
// A gateway that never answers, so the background runs a test starts end without a model.
const gateway = { generate: () => Promise.reject(new Error("No model in tests.")), judge: () => Promise.reject(new Error("No model in tests.")) } as unknown as AiGateway;
const run = (db: Db, name: Name, input: Record<string, unknown>, who: Principal = ASK) => runAction(def(name), who, input, { db, gateway });

const CHECKS = {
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

/** An RFP in drafting with one question approved and one open instruction: ready for final QA. */
function seed(state: (typeof S.rfp_opportunities.$inferInsert)["lifecycle_state"] = "drafting") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "QA RFP", issuer_name: "Issuer", lifecycle_state: state }).returning().get();
  db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, ...CHECKS }).run();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "1.01", category: "security", requirement_text: "1.01", normalized_requirement: "1.01" }).returning().get();
  db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 1, source_label: "9.01", category: "instructions", kind: "instruction", mandatory_level: "mandatory", requirement_text: "Submit by portal.", normalized_requirement: "x" }).run();
  const answer = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Yes.", status: "approved" }).returning().get();
  db.insert(S.workflow_events).values({ correlation_id: "test", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: answer.response_item_id }).run();
  return { db, rfp_id: rfp.rfp_id, requirement_id: q.requirement_id };
}

const lost = (db: Db, rfp_id: string) => {
  expect(recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "lost", outcome_reason: "Price.", confirmed_by: "nikki.parker" }).ok).toBe(true);
};

describe("how Submit's acts reach Ask", () => {
  it("cards the background runs and the debrief, and gives no tool to a person's word", () => {
    const way = (n: Name) => actWay(def(n));
    for (const n of ["final_qa_start", "response_read_again", "placements_suggest", "debrief_record", "debrief_edit", "debrief_mark_answer", "debrief_read_notes"] as const) expect(way(n), n).toBe("card");
    // A person's word goes on the always-human card, which only their press fills; a field's value goes there beside the words it came from.
    for (const n of ["final_qa_sign_off", "instruction_confirm", "submission_no_artifacts", "outcome_record", "outcome_resolve_mismatch", "extracted_field_confirm"] as const) expect(way(n), n).toBe("confirm");
  });

  it("lets only the debrief and the outcome work on a closed RFP", () => {
    const closedOk = Object.values(REGISTRY)
      .filter((d) => (d as ActionDef).closedOk)
      .map((d) => (d as ActionDef).name)
      .filter((n) => /^(debrief|outcome|final_qa|response|placements|instruction|submission|extracted)_/.test(n));
    expect(closedOk.sort()).toEqual(["debrief_edit", "debrief_mark_answer", "debrief_read_notes", "debrief_record", "outcome_record", "outcome_resolve_mismatch"]);
  });
});

describe("Final QA", () => {
  it("names the state move and both reads on its card, and carries the RFP's version", async () => {
    const { db, rfp_id } = seed();
    const p = await preview(db, "final_qa_start", { rfp_id, note: "" });
    expect(p).toMatchObject({
      says: "Start final QA on 1 approved question: the RFP moves to Final QA, the whole response is read for conflicts, and each open instruction gets a suggested place",
      shows: { reads: ["The whole response, for conflicts", "Where each open instruction is met"] },
      versions: { [`rfp:${rfp_id}`]: expect.any(String) },
    });
  });

  it("moves the RFP and starts both reads on the app's own allowance, as the page always has", async () => {
    const { db, rfp_id } = seed();
    expect(await run(db, "final_qa_start", { rfp_id, note: "" }, BUTTON)).toMatchObject({ ok: true, message: "Final QA started. The whole response is being read for conflicts." });
    expect(db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state).toBe("final_qa");
    const started = db.select().from(S.jobs).all();
    expect(started.map((j) => j.kind).sort()).toEqual([PLACE_KIND, READ_KIND].sort());
    for (const j of started) expect(j.payload, j.kind).not.toHaveProperty("spend_owner");
    expect(await preview(db, "final_qa_start", { rfp_id, note: "" })).toMatchObject({ ok: false, message: "Final QA has already started." });
  });

  it("refuses to start before every question is done", async () => {
    const { db, rfp_id } = seed();
    db.update(S.response_items).set({ status: "drafted" }).run();
    expect(await preview(db, "final_qa_start", { rfp_id, note: "" })).toMatchObject({ ok: false, message: "1 of 1 question is not done yet. Final QA starts when every question is done." });
  });

  it("charges a read or search pressed for to the presser (D-182)", async () => {
    const { db, rfp_id } = seed("final_qa");
    expect(await run(db, "response_read_again", { rfp_id }, BUTTON)).toMatchObject({ ok: true, message: "Reading the whole response." });
    db.update(S.jobs).set({ status: "succeeded" }).run();
    expect(await run(db, "placements_suggest", { rfp_id }, BUTTON)).toMatchObject({ ok: true });
    const started = db.select().from(S.jobs).all();
    expect(started.map((j) => j.kind)).toEqual([READ_KIND, PLACE_KIND]);
    for (const j of started) expect(j.payload, j.kind).toMatchObject({ actor_id: "joanna.neal", spend_owner: "joanna.neal", via: "button" });
  });

  it("refuses a second read or search while one is running", async () => {
    const { db, rfp_id } = seed("final_qa");
    expect(await preview(db, "response_read_again", { rfp_id })).toMatchObject({ says: "Read the whole response again: 1 approved answer, for conflicts" });
    expect(await preview(db, "placements_suggest", { rfp_id })).toMatchObject({ says: "Suggest where the response meets 1 open instruction" });
    const live = { rfp_id, correlation_id: "c", status: "running" as const, heartbeat_at: new Date().toISOString() };
    db.insert(S.jobs).values([{ ...live, kind: READ_KIND }, { ...live, kind: PLACE_KIND }]).run();
    expect(await preview(db, "response_read_again", { rfp_id })).toMatchObject({ ok: false, message: "Nothing was started: the read of the whole response is already running. Its result shows on the RFP when it is back." });
    expect(await preview(db, "placements_suggest", { rfp_id })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("keeps the sign-off's note required while final QA waits for a press (D-528 off)", async () => {
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = seed("final_qa");
    expect(await run(db, "final_qa_sign_off", { rfp_id, note: " " }, BUTTON)).toMatchObject({ ok: false, message: "Say what final QA checked. The note stays on the record." });
  });
});

describe("the outcome and the debrief", () => {
  it("records the outcome and the debrief on a closed RFP, and refuses Final QA there", async () => {
    const { db, rfp_id } = seed("submitted");
    lost(db, rfp_id);
    expect(db.select().from(S.rfp_opportunities).get()!.lifecycle_state).toBe("lost_closed");
    expect(await run(db, "debrief_record", { rfp_id, what_worked: "", what_to_change: "Sharper price.", awarded_to: "Acme" }, BUTTON)).toMatchObject({ ok: true });
    expect(await run(db, "outcome_record", { rfp_id, deal_status: "Lost", final_outcome: "lost", outcome_reason: "Price.", client_feedback: "" }, BUTTON)).toMatchObject({ ok: true });
    expect(await run(db, "placements_suggest", { rfp_id }, BUTTON)).toMatchObject({ ok: false, code: "rfp_closed" });
  });

  it("refuses a debrief before the outcome, and a correction or mark that changes nothing", async () => {
    const { db, rfp_id, requirement_id } = seed("submitted");
    expect(await preview(db, "debrief_record", { rfp_id, what_worked: "Fast.", what_to_change: "", awarded_to: "" })).toMatchObject({ ok: false, message: "Record the outcome first. The debrief is about that result." });
    lost(db, rfp_id);
    expect(await preview(db, "debrief_record", { rfp_id, what_worked: "Fast.", what_to_change: "", awarded_to: "" })).toMatchObject({ says: "Record the debrief on the lost outcome" });
    await run(db, "debrief_record", { rfp_id, what_worked: "Fast.", what_to_change: "", awarded_to: "" }, BUTTON);
    const { debrief_id } = db.select().from(S.debriefs).get()!;
    expect(await preview(db, "debrief_edit", { rfp_id, debrief_id, what_worked: "Fast.", what_to_change: "", awarded_to: "" })).toMatchObject({ ok: false, message: "Nothing was changed: the debrief already reads that way. Say what should be different." });
    expect(await preview(db, "debrief_edit", { rfp_id, debrief_id, what_worked: "Fast.", what_to_change: "", awarded_to: "Acme" })).toMatchObject({ says: "Correct the debrief: Awarded to", shows: { before: { awarded_to: null }, after: { awarded_to: "Acme" } } });
    expect(await preview(db, "debrief_mark_answer", { rfp_id, requirement_id, mark: "rework", note: "" })).toMatchObject({ ok: false, message: "Say what to rework, so the next writer knows." });
    await run(db, "debrief_mark_answer", { rfp_id, requirement_id, mark: "reuse", note: "" }, BUTTON);
    expect(await preview(db, "debrief_mark_answer", { rfp_id, requirement_id, mark: "reuse", note: "" })).toMatchObject({ ok: false, message: "Nothing was changed: the answer's mark already reads that way. Say what should be different." });
  });

  it("refuses notes too short to read before any model runs", async () => {
    const { db, rfp_id } = seed("submitted");
    expect(await preview(db, "debrief_read_notes", { rfp_id, notes: "We lost." })).toMatchObject({ ok: false, message: "Paste the notice or the notes first." });
  });
});

describe("Fields", () => {
  it("confirms only a field on the RFP the input names", async () => {
    const { db, rfp_id } = seed();
    const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Issuer" }).returning().get();
    const field = db.insert(S.extracted_fields).values({ rfp_id: other.rfp_id, field_name: "incumbent", extracted_value: "Acme", status: "ambiguous", confidence: 0.9 }).returning().get();
    expect(await run(db, "extracted_field_confirm", { rfp_id, extracted_field_id: field.extracted_field_id, human_value: "Acme" }, BUTTON)).toMatchObject({ ok: false, message: "That extracted field is gone. Reload and try again." });
    expect(await run(db, "extracted_field_confirm", { rfp_id: other.rfp_id, extracted_field_id: field.extracted_field_id, human_value: "Acme" }, BUTTON)).toMatchObject({ ok: true });
  });
});

/** A card Ask makes for an act, from the context alone; the test fails on a refusal. */
async function card(db: Db, name: Name, input: Record<string, unknown>, who: Principal = ASK): Promise<string> {
  const r = await mintCard(db, def(name), who, input);
  if (!r.ok) throw new Error(r.message);
  return r.card_id;
}

/** The person's press on their own card, from any surface: it runs as them, via Ask, on the card's turn. */
const pressed = (db: Db, card_id: string, edits?: Record<string, unknown>, who: Principal = BUTTON) => press(db, who, { card_id, decision: "accepted", ...(edits ? { edits } : {}) }, undefined, gateway);

const eventOf = (db: Db, rfp_id: string, event_type: (typeof S.workflow_events.$inferSelect)["event_type"]) =>
  db.select().from(S.workflow_events).where(and(eq(S.workflow_events.rfp_id, rfp_id), eq(S.workflow_events.event_type, event_type))).orderBy(desc(S.workflow_events.sequence)).get();

const instructionId = (db: Db) => db.select().from(S.requirements).where(eq(S.requirements.kind, "instruction")).get()!.requirement_id;

describe("Final QA's sign-off and an instruction's place on Ask's always-human card", () => {
  it("names the instruction as the matrix does, offers the suggested place without filling it, and refuses one with nothing to confirm", async () => {
    const { db, rfp_id, requirement_id } = seed("final_qa");
    const id = instructionId(db);
    expect(Object.keys((contextInput(def("instruction_confirm")) as unknown as { shape: object }).shape)).toEqual(["rfp_id", "requirement_id"]);
    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id: id })).toMatchObject({
      says: 'Confirm where the response meets 9.01, "Submit by portal.", under your name',
      versions: { [`requirements:${id}`]: expect.any(String), [`placement:${id}`]: expect.any(String) },
      from: "buyer_file",
    });
    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id: id })).not.toHaveProperty("offers");
    // D-121: the place a read suggested is the app's own, shown beside Use; the card marks it and fills nothing.
    db.insert(S.workflow_events).values({ correlation_id: "test", rfp_id, event_type: "requirement.compliance_suggested", actor_type: "system", actor_id: "test", metadata: { placements: [{ requirement_id: id, where: "Cover letter", passage: "TSI submits by portal." }] } }).run();
    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id: id })).toMatchObject({ offers: { how: { suggested: 'Cover letter: "TSI submits by portal."' } } });
    const made = await card(db, "instruction_confirm", { rfp_id, requirement_id: id });
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, made)).get()!.action_input).toEqual({ rfp_id, requirement_id: id });
    expect((await cardViews(db, ASK, [ASK.correlation_id]))[made].person).toEqual([
      { name: "how", label: "Where the response meets it", kind: "line", required: true, reasons: [], options: [], suggested: 'Cover letter: "TSI submits by portal."', agrees: [], when: null },
    ]);

    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id })).toMatchObject({ ok: false, message: "1.01 is a question: its approved answer meets it, so there is nothing to confirm." });
    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id: "nope" })).toMatchObject({ ok: false, message: "That instruction is not on this RFP's list of mandatory requirements. Read Submit › Checklist again for its id, under mandatory_requirements." });
    const loose = db.insert(S.requirements).values({ rfp_id, ordinal: 2, source_label: "9.02", category: "instructions", kind: "instruction", mandatory_level: "informational", requirement_text: "Use 11pt type.", normalized_requirement: "y" }).returning().get();
    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id: loose.requirement_id })).toMatchObject({ ok: false, message: expect.stringMatching(/^That instruction is not mandatory/) });
  });

  it("confirms the place in the person's own words, then signs final QA off with what they checked, each recorded as theirs via Ask", async () => {
    // The old way (FINAL_QA_START=press): a person starts final QA, and the start and the sign-off check. D-528's way is in final-qa-start.test.ts.
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = seed("final_qa");
    const id = instructionId(db);
    // The matrix's open row is what stands before the sign-off, as the sign-off itself says.
    expect(await preview(db, "final_qa_sign_off", { rfp_id })).toMatchObject({ ok: false, message: "The list of mandatory requirements has 1 open row (9.01). Close it, then sign off." });

    expect(await mintCard(db, def("instruction_confirm"), ASK, { rfp_id, requirement_id: id, how: "Cover letter" })).toMatchObject({ ok: false, message: expect.stringMatching(/^how is the person's to fill on the card/) });
    const place = await card(db, "instruction_confirm", { rfp_id, requirement_id: id });
    expect(await pressed(db, place, { how: "  " })).toMatchObject({ ok: false, message: `Nothing was recorded: the card's field "Where the response meets it" is empty. Fill it in and press again.` });
    expect(await pressed(db, place, { how: "Cover letter", requirement_id: "another" })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(eventOf(db, rfp_id, "requirement.compliance_confirmed")).toBeUndefined();
    expect(await pressed(db, place, { how: "Cover letter, page 2" })).toMatchObject({ ok: true, message: "9.01 confirmed." });
    expect(eventOf(db, rfp_id, "requirement.compliance_confirmed")).toMatchObject({ actor_id: "joanna.neal", reason: "Cover letter, page 2", metadata: { via: "ask", turn_id: ASK.correlation_id, rationale_from: "typed" } });
    expect(await preview(db, "instruction_confirm", { rfp_id, requirement_id: id })).toMatchObject({ ok: false, message: "9.01 is already met: Cover letter, page 2, confirmed by Joanna Neal." });

    expect(await preview(db, "final_qa_sign_off", { rfp_id })).toMatchObject({ says: "Sign off final QA on QA RFP under your name", versions: { [`rfp:${rfp_id}`]: expect.any(String), [`final_qa:${rfp_id}`]: expect.any(String) } });
    expect(await mintCard(db, def("final_qa_sign_off"), ASK, { rfp_id, note: "All read." })).toMatchObject({ ok: false, message: expect.stringMatching(/^note is the person's to fill on the card/) });
    const signOff = await card(db, "final_qa_sign_off", { rfp_id });
    // D-528: the card's field may be empty; with final QA waiting for a press, the sign-off itself asks for the note.
    expect(await pressed(db, signOff)).toMatchObject({ ok: false, message: "Say what final QA checked. The note stays on the record." });
    expect(eventOf(db, rfp_id, "final_qa.signed_off")).toBeUndefined();
    expect(await pressed(db, signOff, { note: "Every answer read against the questionnaire." })).toMatchObject({ ok: true, message: "Final QA signed off. Authorizing the submission is next." });
    expect(eventOf(db, rfp_id, "final_qa.signed_off")).toMatchObject({ actor_id: "joanna.neal", reason: "Every answer read against the questionnaire.", metadata: { via: "ask", turn_id: ASK.correlation_id, rationale_from: "typed" } });
    expect(await preview(db, "final_qa_sign_off", { rfp_id })).toMatchObject({ ok: false, message: "Final QA is already signed off." });
  });

  it("refuses the sign-off for whatever the sign-off refuses: not in final QA, an approval lost, the Review checks open", async () => {
    // The old way (FINAL_QA_START=press): a person starts final QA, and the start and the sign-off check. D-528's way is in final-qa-start.test.ts.
    vi.stubEnv("FINAL_QA_START", "press");
    const drafting = seed();
    expect(await preview(drafting.db, "final_qa_sign_off", { rfp_id: drafting.rfp_id })).toMatchObject({ ok: false, message: expect.stringMatching(/\. Sign-off happens in final QA\.$/) });
    const { db, rfp_id } = seed("final_qa");
    await run(db, "instruction_confirm", { rfp_id, requirement_id: instructionId(db), how: "Cover letter" }, BUTTON);
    const ready = await card(db, "final_qa_sign_off", { rfp_id });
    db.update(S.response_items).set({ status: "drafted" }).run();
    expect(await preview(db, "final_qa_sign_off", { rfp_id })).toMatchObject({ ok: false, message: "1 of 1 question is no longer done: an answer changed or a file came off during final QA. Approve or attach it again, then sign off." });
    // The card made before reads as moved on, and nothing runs.
    expect(await pressed(db, ready, { note: "Read it all." })).toMatchObject({ ok: false, code: "moved_on" });
    expect(eventOf(db, rfp_id, "final_qa.signed_off")).toBeUndefined();
    db.update(S.response_items).set({ status: "approved" }).run();
    db.insert(S.portal_checklists).values({ rfp_id, ...CHECKS, q_and_a_checked: false, attested_at: "2026-09-02T00:00:00.000Z" }).run();
    expect(await preview(db, "final_qa_sign_off", { rfp_id })).toMatchObject({ ok: false, message: "Confirm the Review checks before signing off final QA: Q&A reviewed." });
  });
});

describe('"No forms required" on Ask\'s always-human card', () => {
  it("records what the person checked as theirs via Ask, and refuses once it is said or a form is listed", async () => {
    const { db, rfp_id } = seed();
    expect(await preview(db, "submission_no_artifacts", { rfp_id })).toMatchObject({ says: "Confirm QA RFP asks for no separate forms or exhibits, under your name", versions: { [`required_artifacts:${rfp_id}`]: expect.any(String) } });
    expect(await mintCard(db, def("submission_no_artifacts"), ASK, { rfp_id, note: "Section 5." })).toMatchObject({ ok: false, message: expect.stringMatching(/^note is the person's to fill on the card/) });
    const made = await card(db, "submission_no_artifacts", { rfp_id });
    expect(await pressed(db, made, { note: "" })).toMatchObject({ ok: false, message: `Nothing was recorded: the card's field "What you checked" is empty. Fill it in and press again.` });
    expect(await pressed(db, made, { note: "Section 5 lists no forms." })).toMatchObject({ ok: true, message: "Recorded: no forms or exhibits are required." });
    expect(eventOf(db, rfp_id, "required_artifact.none_confirmed")).toMatchObject({ actor_id: "joanna.neal", reason: "Section 5 lists no forms.", metadata: { via: "ask", turn_id: ASK.correlation_id, rationale_from: "typed" } });
    expect(await preview(db, "submission_no_artifacts", { rfp_id })).toMatchObject({ ok: false, message: expect.stringMatching(/^Joanna Neal already checked the solicitation on \w{3} \d{1,2}: none are required\.$/) });

    const listed = seed();
    listed.db.insert(S.required_artifacts).values({ rfp_id: listed.rfp_id, name: "Signed bid bond", kind: "form", timing: "with_bid" }).run();
    expect(await preview(listed.db, "submission_no_artifacts", { rfp_id: listed.rfp_id })).toMatchObject({ ok: false, message: "This RFP has required artifacts now. Provide those instead." });
  });
});

describe("the outcome on Ask's always-human card", () => {
  function fixture(): { db: Db; fx: AskFixture } {
    vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
    const db = openDb(":memory:");
    try {
      return { db, fx: seedAskFixture(db, ASK_FIXTURE_NOW) };
    } finally {
      vi.useRealTimers();
    }
  }

  it("records the person's outcome on a closed RFP via Ask, refusing a pick it did not offer, and moves on a card made before", async () => {
    const { db, fx } = fixture();
    const rfp_id = fx.rfps.CLOSED;
    const w1 = principalFor(fx, "W1");
    const atButton: Principal = { ...w1, via: "button", correlation_id: "press-1" };
    expect(await def("outcome_record").preview!({ rfp_id }, { db, principal: w1 })).toMatchObject({
      says: "Record the outcome of Lakeview Medical Center RFP LMC-2026-07 Self-Pay Collections again, under your name",
      shows: { on_record: { outcome: "lost", crm: "Lost", agrees: true } },
      versions: { [`outcome_records:${rfp_id}`]: expect.any(String), [`crm_rfp:${rfp_id}`]: expect.any(String) },
    });
    expect(await def("outcome_record").preview!({ rfp_id }, { db, principal: w1 })).not.toHaveProperty("offers");
    // No receipt, no outcome: Debrief doesn't offer the form yet.
    expect(await def("outcome_record").preview!({ rfp_id: fx.rfps.DRAFT }, { db, principal: w1 })).toMatchObject({ ok: false, message: "No outcome yet: it is recorded on Debrief once the receipt is in. Record the receipt on Submit › Checklist first." });

    expect(await mintCard(db, def("outcome_record"), w1, { rfp_id, final_outcome: "won" })).toMatchObject({ ok: false, message: expect.stringMatching(/^final_outcome is the person's to fill on the card/) });
    const first = await card(db, "outcome_record", { rfp_id }, w1);
    const second = await card(db, "outcome_record", { rfp_id }, w1);
    const view = (await cardViews(db, w1, [w1.correlation_id]))[first];
    expect(view.person?.map((f) => [f.name, f.kind, f.required, f.suggested])).toEqual([
      ["final_outcome", "choice", true, null],
      ["deal_status", "choice", false, null],
      ["outcome_reason", "words", false, null],
      ["client_feedback", "words", false, null],
    ]);
    expect(view.person?.[0].options.map((o) => o.label)).toEqual(["Won", "Lost", "Withdrawn", "Cancelled", "No decision"]);

    const before = db.select().from(S.outcome_records).all().length;
    expect(await pressed(db, first, { outcome_reason: "Price." }, atButton)).toMatchObject({ ok: false, message: `Nothing was recorded: nothing is picked for "Final outcome". Choose one and press again.` });
    expect(await pressed(db, first, { final_outcome: "unknown" }, atButton)).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(await pressed(db, first, { final_outcome: "won", deal_status: "Maybe" }, atButton)).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(db.select().from(S.outcome_records).all()).toHaveLength(before);

    expect(await pressed(db, first, { final_outcome: "won", deal_status: "Lost", outcome_reason: "The award letter named TSI." }, atButton)).toMatchObject({ ok: true, message: "Recorded as a mismatch: the CRM and this record disagree. Resolve it below." });
    expect(eventOf(db, rfp_id, "outcome.recorded")).toMatchObject({
      actor_id: w1.actor_id,
      reason: "The award letter named TSI.",
      metadata: { final_outcome: "won", deal_status: "Lost", reconciliation_status: "mismatch", via: "ask", turn_id: w1.correlation_id, rationale_from: "typed" },
    });
    expect(await pressed(db, second, { final_outcome: "lost" }, atButton)).toMatchObject({ ok: false, code: "moved_on" });
  });

  it("resolves the mismatch with the person's pick and why, naming both sides, and refuses where there is none to resolve", async () => {
    const { db, fx } = fixture();
    const rfp_id = fx.rfps.CLOSED;
    const w1 = principalFor(fx, "W1");
    const atButton: Principal = { ...w1, via: "button", correlation_id: "press-1" };
    const mismatch = (input: Record<string, unknown>) => def("outcome_resolve_mismatch").preview!(input, { db, principal: w1 });
    expect(await mismatch({ rfp_id })).toMatchObject({ ok: false, message: "There is no outcome mismatch to resolve on this RFP." });
    expect(recordOutcome(db, { rfp_id, deal_status: "Won", final_outcome: "lost", confirmed_by: "sadie.adams" }).ok).toBe(true);
    expect(await mismatch({ rfp_id })).toMatchObject({
      says: "Resolve the outcome mismatch on Lakeview Medical Center RFP LMC-2026-07 Self-Pay Collections, where this record says Lost and the CRM says Won, under your name",
      shows: { this_record: "Lost", crm: "Won" },
      versions: { [`outcome_records:${rfp_id}`]: expect.any(String) },
    });

    expect(await mintCard(db, def("outcome_resolve_mismatch"), w1, { rfp_id, rationale: "The award letter." })).toMatchObject({ ok: false, message: expect.stringMatching(/^rationale is the person's to fill on the card/) });
    const made = await card(db, "outcome_resolve_mismatch", { rfp_id }, w1);
    expect(await pressed(db, made, { final_outcome: "lost" }, atButton)).toMatchObject({ ok: false, message: `Nothing was recorded: the card's field "Why" is empty. Fill it in and press again.` });
    expect(await pressed(db, made, { rationale: "The CRM is right." }, atButton)).toMatchObject({ ok: false, message: `Nothing was recorded: nothing is picked for "Final outcome". Choose one and press again.` });
    expect(await pressed(db, made, { final_outcome: "lost", rationale: "The award went to Northgate; the CRM was entered early." }, atButton)).toMatchObject({ ok: true, message: "Mismatch resolved: Lost. Both sources stay on the record." });
    expect(eventOf(db, rfp_id, "outcome.recorded")).toMatchObject({
      actor_id: w1.actor_id,
      reason: "The award went to Northgate; the CRM was entered early.",
      metadata: { resolution: "mismatch_resolved", final_outcome: "lost", via: "ask", turn_id: w1.correlation_id, rationale_from: "typed" },
    });
    expect(await mismatch({ rfp_id })).toMatchObject({ ok: false, message: expect.stringMatching(/^Mismatch resolved by .+\. Both sources stay on the record; record the outcome again on Debrief to change it\.$/) });
  });

  it("marks the outcome a pasted notice suggests, before one is recorded, and selects nothing", async () => {
    const { db, rfp_id } = seed("awaiting_outcome");
    db.insert(S.submission_receipts).values({ rfp_id, submitted_at: "2026-10-01T15:00:00.000Z", submission_method: "portal", submitted_by: "nikki.parker", confirmation_type: "portal_screen" }).run();
    const proposal = { kind: "regret_notice", final_outcome: "lost", awarded_to: "Acme", loss_themes: ["price"], outcome_reason: "Price.", client_feedback: "", what_worked: "", what_to_change: "", marks: [], read_at: "2026-10-02T15:00:00.000Z" };
    db.insert(S.workflow_events).values({ correlation_id: "test", rfp_id, event_type: "outcome.notes_read", actor_type: "user", actor_id: "joanna.neal", metadata: { proposal } }).run();
    expect(await preview(db, "outcome_record", { rfp_id })).toMatchObject({ says: "Record the outcome of QA RFP, under your name", offers: { final_outcome: { suggested: "lost" } } });
    const made = await card(db, "outcome_record", { rfp_id });
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, made)).get()!.action_input).toEqual({ rfp_id });
    expect((await cardViews(db, ASK, [ASK.correlation_id]))[made].person?.[0]).toMatchObject({ name: "final_outcome", suggested: "lost" });
  });
});
