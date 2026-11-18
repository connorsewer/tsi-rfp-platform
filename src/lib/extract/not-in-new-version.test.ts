import { asc, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { reverserOf } from "@/lib/actions/reversers";
import { openDb, type Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { package_items, requirement_gates, requirements, response_items, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { setReplaces } from "@/lib/ingest/replaces";
import { atStake, heldByGate, whoIsTold } from "./dropped-words";
import { droppedRows, NOT_IN_NEW_VERSION, takeOffList, takeOffPreview, undoTakeOff } from "./not-in-new-version";
import { REMOVED_STATUS } from "./outline";
import { removedRows } from "./removed-rows";
import { putBackRow } from "./requirement-undo";

const nikki: Principal = { actor_id: "nikki.parker", correlation_id: "take-off-1", via: "button" } as Principal;

/**
 * D-524 PR 2, the test from the plan (New Jersey): the v2 workbook has Business and Technical rows with work on them; v3
 * replaces it under a new name. The Technical rows v3 dropped are listed, removed with their expert questions, and come back;
 * a dropped row with a gate is listed and stays, as Remove keeps it.
 */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "NJNG AR Collection", issuer_name: "New Jersey Natural Gas", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = (name: string) =>
    db
      .insert(package_items)
      .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "nikki.parker", storage_reference: `unused/${name}`, document_type: "questionnaire", version_status: "current", requirements_source: true })
      .returning()
      .get().package_item_id;
  const v2 = file("Appendix 1 NJR RFP for AR Collection Solution v2.xlsx");
  const v3 = file("Appendix 1 NJR RFP for AR Collection Solution v3.xlsx");
  let ordinal = 0;
  const row = (label: string, text: string, from: string) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: from, locator_type: "page", locator_value: "Sheet 1", captured_by: "nikki.parker" }).returning().get().source_reference_id;
    return db
      .insert(requirements)
      .values({ rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", mandatory_level: "mandatory", source_label: label, source_reference_ids: [ref] })
      .returning()
      .get().requirement_id;
  };
  const business = row("B-1", "Describe your payment portal.", v3);
  const approved = row("T-4", "Describe how the solution integrates with SAP IS-U.", v2);
  const drafted = row("T-9", "Provide your recovery time objective.", v2);
  const asked = row("S-2", "Do you hold a SOC 2 Type II report?", v2);
  const answer = (requirement_id: string, status: "drafted" | "approved") => db.insert(response_items).values({ rfp_id, requirement_id, response_text: "Our answer.", status, edited_by: "joana" }).run();
  answer(business, "drafted");
  answer(approved, "approved");
  answer(drafted, "drafted");
  answer(asked, "drafted");
  const question = db.insert(sme_questions).values({ rfp_id, requirement_id: asked, domain: "security", subject: "SOC 2", body: "Do we hold SOC 2?", status: "awaiting_response" }).returning().get().sme_question_id;
  const gated = row("I-3", "Provide a certificate of insurance.", v2);
  db.insert(requirement_gates).values({ rfp_id, requirement_id: gated, gate_category: "insurance", system_classification: "unresolved", system_rationale: "Marked by a person.", confidence: 0 }).run();
  expect(setReplaces(db, { rfp_id, package_item_id: v3, replaces: v2, by: { actor_id: "nikki.parker", actor_type: "user", correlation_id: "replaces-1" } }).ok).toBe(true);
  return { db, rfp_id, business, approved, drafted, asked, question, gated };
}

const status = (db: Db, id: string) => db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, id)).get()!.s;

/** Undo of the whole act, as Undo this turn runs it: each event of the act, newest first, by its reverser. */
function undoAct(db: Db, correlation_id: string) {
  const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, correlation_id)).orderBy(desc(workflow_events.sequence)).all() as WorkflowEventRow[];
  const by = { principal: { ...nikki, correlation_id: "undo-1" }, undoes_turn: correlation_id };
  return events.map((e) => reverserOf(e)?.(db, e, by));
}

describe("Take off the list (D-524 PR 2)", () => {
  it("lists the rows only on the replaced file, approved answers first, with what is on each", () => {
    const { db, rfp_id, approved, drafted, asked, gated } = setup();
    const rows = droppedRows(db, rfp_id);
    expect(rows.map((r) => r.id)).toEqual([approved, drafted, asked, gated]);
    expect(rows[0]).toMatchObject({ label: "T-4", approved: true, answer: "Approved", file: "Appendix 1 NJR RFP for AR Collection Solution v2.xlsx" });
    expect(rows[2]).toMatchObject({ label: "S-2", questions: 1, gate: false });
    expect(rows[3]).toMatchObject({ label: "I-3", gate: true });
    // Design MUST: the dialog says what is at stake, and that nobody gets a message.
    expect(atStake(rows)).toBe("1 approved answer and 1 open expert question are on these rows.");
    expect(atStake([rows[1]])).toBeNull();
    expect(whoIsTold(rows)).toMatch(/^Nobody gets a message\./);
    expect(whoIsTold([rows[0]])).toBeNull();
    expect(heldByGate(rows)).toBe("I-3 has a gate. It is recorded as Not a gate, and Undo puts it back.");
  });

  it("removes them with their open expert questions, keeps the drafts, and the counts drop", () => {
    const { db, rfp_id, business, approved, drafted, asked, question, gated } = setup();
    const r = takeOffList(db, nikki, { rfp_id, requirement_ids: [approved, drafted, asked] });
    expect(r).toMatchObject({ ok: true, message: "3 questions removed from the list, 1 with an approved answer. 1 expert question withdrawn." });
    for (const id of [approved, drafted, asked]) expect(status(db, id)).toBe(REMOVED_STATUS);
    expect(status(db, business)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(response_items).all()).toHaveLength(4);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("withdrawn");
    // The gated row stays on the list, and is still listed until its gate is recorded.
    expect(droppedRows(db, rfp_id).map((r) => r.id)).toEqual([gated]);
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "take-off-1")).orderBy(asc(workflow_events.sequence)).all();
    expect(events.every((e) => (e.metadata as { reason?: string }).reason === NOT_IN_NEW_VERSION)).toBe(true);
    // A row taken off waits on the Removed list, to put back.
    expect(removedRows(db, rfp_id).map((x) => x.id).sort()).toEqual([approved, drafted, asked].sort());
  });

  it("refuses a row that still comes from a file Signet reads and a row already removed; a row with a gate goes, its gate recorded as Not a gate (D-545)", () => {
    const { db, rfp_id, business, drafted, gated } = setup();
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [business] })).toEqual({ ok: false, message: "B-1 still comes from a file Signet reads, so it stays on the list." });
    expect(takeOffList(db, nikki, { rfp_id, requirement_ids: [drafted, business] }).ok).toBe(false);
    expect(status(db, drafted)).not.toBe(REMOVED_STATUS);
    // D-545: as Remove, the gate is recorded as Not a gate in the same act, so no gate is left open on a removed row.
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [gated] }).ok).toBe(true);
    expect(takeOffList(db, nikki, { rfp_id, requirement_ids: [drafted] }).ok).toBe(true);
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [drafted] })).toEqual({ ok: false, message: "T-9 is removed already. Reload the page." });
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [] }).ok).toBe(false);
    db.update(rfp_opportunities).set({ lifecycle_state: "submitted" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [gated] })).toEqual({ ok: false, message: "The RFP is sent or closed, so its list stays as it is." });
  });

  it("takes off a row with a gate, recording the gate as Not a gate, and Undo puts the gate back (D-545)", () => {
    const { db, rfp_id, gated } = setup();
    expect(takeOffList(db, nikki, { rfp_id, requirement_ids: [gated] })).toMatchObject({ ok: true, message: "1 question removed from the list. 1 gate recorded as Not a gate." });
    expect(status(db, gated)).toBe(REMOVED_STATUS);
    const gate = () => db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, gated)).get()!;
    expect(gate().final_disposition).toBe("not_a_gate");
    expect(undoAct(db, "take-off-1").filter(Boolean).every((x) => x?.ok)).toBe(true);
    expect(status(db, gated)).not.toBe(REMOVED_STATUS);
    expect(gate().final_disposition).toBe("unresolved");
  });

  it("Undo brings back every row and its expert questions", () => {
    const { db, rfp_id, approved, drafted, asked, question } = setup();
    takeOffList(db, nikki, { rfp_id, requirement_ids: [approved, drafted, asked] });
    expect(undoAct(db, "take-off-1").every((x) => x?.ok)).toBe(true);
    for (const id of [approved, drafted, asked]) expect(status(db, id)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("awaiting_response");
  });

  it("Put back on one row brings back that row with its expert question", () => {
    const { db, rfp_id, drafted, asked, question } = setup();
    takeOffList(db, nikki, { rfp_id, requirement_ids: [drafted, asked] });
    expect(putBackRow(db, { ...nikki, correlation_id: "put-back-1" }, { rfp_id, requirement_id: asked }).ok).toBe(true);
    expect(status(db, asked)).not.toBe(REMOVED_STATUS);
    expect(status(db, drafted)).toBe(REMOVED_STATUS);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("awaiting_response");
  });

  it("an expert question someone changed since stays as it is on Undo", () => {
    const { db, rfp_id, asked, question } = setup();
    takeOffList(db, nikki, { rfp_id, requirement_ids: [asked] });
    db.insert(workflow_events).values({ correlation_id: "later", rfp_id, event_type: "sme_question.words_changed", actor_type: "user", actor_id: "joana", related_object_type: "sme_question", related_object_id: question, metadata: {} }).run();
    const results = undoAct(db, "take-off-1");
    expect(results.some((x) => x && !x.ok)).toBe(true);
    expect(status(db, asked)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("withdrawn");
  });

  it("sets Signet's own untouched draft aside, as Remove does, and Undo puts it back", () => {
    const { db, rfp_id } = setup();
    const v2 = db.select().from(package_items).where(eq(package_items.original_filename, "Appendix 1 NJR RFP for AR Collection Solution v2.xlsx")).get()!.package_item_id;
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: v2, locator_type: "page", locator_value: "Sheet 1", captured_by: "nikki.parker" }).returning().get().source_reference_id;
    const signet = db.insert(requirements).values({ rfp_id, ordinal: 99, requirement_text: "Describe your escalation path.", normalized_requirement: "x", category: "general", kind: "question", mandatory_level: "mandatory", source_label: "T-12", source_reference_ids: [ref] }).returning().get().requirement_id;
    db.insert(response_items).values({ rfp_id, requirement_id: signet, response_text: "Signet's draft.", status: "drafted" }).run();
    const live = () => db.select().from(response_items).where(eq(response_items.requirement_id, signet)).all().map((r) => r.status);
    expect(takeOffList(db, nikki, { rfp_id, requirement_ids: [signet] }).ok).toBe(true);
    // Withdrawn and kept, as Remove sets it aside (D-521).
    expect(live()).not.toContain("drafted");
    // The set-aside draft has no reverser of its own: the row's reverser puts it back (D-521).
    expect(undoAct(db, "take-off-1").filter(Boolean).every((x) => x?.ok)).toBe(true);
    expect(status(db, signet)).not.toBe(REMOVED_STATUS);
    expect(live()).toEqual(["drafted"]);
  });

  it("the toast's Undo brings back the rows and their expert questions", () => {
    const { db, rfp_id, approved, asked, question } = setup();
    const r = takeOffList(db, nikki, { rfp_id, requirement_ids: [approved, asked] });
    expect(undoTakeOff(db, { ...nikki, correlation_id: "undo-toast" }, { rfp_id, batch: r.batch! })).toEqual({ ok: true, message: "2 questions back on the list." });
    for (const id of [approved, asked]) expect(status(db, id)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("awaiting_response");
  });
});
