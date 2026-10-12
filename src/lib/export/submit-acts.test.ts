import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { actWay } from "@/lib/ask/acts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordOutcome } from "./submission";
import { PLACE_KIND } from "./compliance-suggest";
import { READ_KIND } from "./response-read";

// WO-ask step 2, slice C: Submit (Final QA, the matrix, the outcome), the debrief and Fields, defined once.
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
    for (const n of ["final_qa_sign_off", "instruction_confirm", "submission_no_artifacts", "outcome_record", "outcome_resolve_mismatch", "extracted_field_confirm"] as const) expect(way(n), n).toBeNull();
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
  it("names the state move and both reads on its card, and carries the RFP's version (H3)", async () => {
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

  it("refuses to start before every question is approved", async () => {
    const { db, rfp_id } = seed();
    db.update(S.response_items).set({ status: "drafted" }).run();
    expect(await preview(db, "final_qa_start", { rfp_id, note: "" })).toMatchObject({ ok: false, message: "1 of 1 question has no approved answer. Final QA starts when every question is approved." });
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
    expect(await preview(db, "response_read_again", { rfp_id })).toMatchObject({ ok: false, message: "Nothing was started: the read of the whole response is already running. Its result shows on the RFP when it's back." });
    expect(await preview(db, "placements_suggest", { rfp_id })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("keeps the sign-off's note required", async () => {
    const { db, rfp_id } = seed("final_qa");
    expect(await run(db, "final_qa_sign_off", { rfp_id, note: " " }, BUTTON)).toMatchObject({ ok: false, message: "Say what final QA checked." });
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
    expect(await run(db, "extracted_field_confirm", { rfp_id, extracted_field_id: field.extracted_field_id, human_value: "Acme" }, BUTTON)).toMatchObject({ ok: false, message: "That extracted field is gone." });
    expect(await run(db, "extracted_field_confirm", { rfp_id: other.rfp_id, extracted_field_id: field.extracted_field_id, human_value: "Acme" }, BUTTON)).toMatchObject({ ok: true });
  });
});
