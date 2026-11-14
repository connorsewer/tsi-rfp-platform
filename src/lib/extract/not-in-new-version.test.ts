import { and, asc, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { reverserOf } from "@/lib/actions/reversers";
import { openDb, type Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { department_asks, departments, package_items, requirements, response_items, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { setReplaces } from "@/lib/ingest/replaces";
import { atStake, whoIsTold } from "./dropped-words";
import { droppedRows, NOT_IN_NEW_VERSION, takeOffList, takeOffPreview } from "./not-in-new-version";
import { REMOVED_STATUS } from "./outline";
import { removedRows } from "./removed-rows";
import { putBackRow } from "./requirement-undo";

const nikki: Principal = { actor_id: "nikki.parker", correlation_id: "take-off-1", via: "button" } as Principal;

/**
 * D-524 PR 2, the test from the plan (New Jersey): the v2 workbook has Business and Technical rows with work on them; v3
 * replaces it under a new name. The Technical rows v3 dropped are listed, taken off with their asks, and come back.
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
  const answer = (requirement_id: string, status: "drafted" | "approved") => db.insert(response_items).values({ rfp_id, requirement_id, response_text: "Our answer.", status }).run();
  answer(business, "drafted");
  answer(approved, "approved");
  answer(drafted, "drafted");
  answer(asked, "drafted");
  const question = db.insert(sme_questions).values({ rfp_id, requirement_id: asked, domain: "security", subject: "SOC 2", body: "Do we hold SOC 2?", status: "awaiting_response" }).returning().get().sme_question_id;
  const department_id = db.insert(departments).values({ name: "Security" }).returning().get().department_id;
  const ask = db.insert(department_asks).values({ send_id: "send-1", department_id, rfp_id, requirement_id: asked, sent_by: "nikki.parker" }).returning().get().department_ask_id;
  expect(setReplaces(db, { rfp_id, package_item_id: v3, replaces: v2, by: { actor_id: "nikki.parker", actor_type: "user", correlation_id: "replaces-1" } }).ok).toBe(true);
  return { db, rfp_id, business, approved, drafted, asked, question, ask };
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
    const { db, rfp_id, approved, drafted, asked } = setup();
    const rows = droppedRows(db, rfp_id);
    expect(rows.map((r) => r.id)).toEqual([approved, drafted, asked]);
    expect(rows[0]).toMatchObject({ label: "T-4", approved: true, answer: "Approved", file: "Appendix 1 NJR RFP for AR Collection Solution v2.xlsx" });
    expect(rows[2]).toMatchObject({ label: "S-2", questions: 1, asks: 1 });
    // Design MUST: the dialog says what is at stake, and that nobody gets a message.
    expect(atStake(rows)).toBe("1 approved answer, 1 open expert question and 1 department ask are on these rows.");
    expect(atStake([rows[1]])).toBeNull();
    expect(whoIsTold(rows)).toMatch(/^Nobody gets a message\./);
    expect(whoIsTold([rows[0]])).toBeNull();
  });

  it("takes them off with their open asks, keeps the drafts, and the counts drop", () => {
    const { db, rfp_id, business, approved, drafted, asked, question, ask } = setup();
    const r = takeOffList(db, nikki, { rfp_id, requirement_ids: [approved, drafted, asked] });
    expect(r).toMatchObject({ ok: true, message: "3 questions removed from the list, 1 with an approved answer. 1 expert question and 1 department ask withdrawn." });
    for (const id of [approved, drafted, asked]) expect(status(db, id)).toBe(REMOVED_STATUS);
    expect(status(db, business)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(response_items).all()).toHaveLength(4);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("withdrawn");
    expect(db.select().from(department_asks).where(eq(department_asks.department_ask_id, ask)).get()!.state).toBe("taken_back");
    expect(droppedRows(db, rfp_id)).toEqual([]);
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "take-off-1")).orderBy(asc(workflow_events.sequence)).all();
    expect(events.every((e) => (e.metadata as { reason?: string }).reason === NOT_IN_NEW_VERSION)).toBe(true);
    // A row taken off waits on the Removed list, to put back.
    expect(removedRows(db, rfp_id).map((x) => x.id).sort()).toEqual([approved, drafted, asked].sort());
  });

  it("refuses a row that still comes from a file Signet reads, and a row already off the list", () => {
    const { db, rfp_id, business, drafted } = setup();
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [business] })).toEqual({ ok: false, message: "B-1 still comes from a file Signet reads, so it stays on the list." });
    expect(takeOffList(db, nikki, { rfp_id, requirement_ids: [drafted, business] }).ok).toBe(false);
    expect(status(db, drafted)).not.toBe(REMOVED_STATUS);
    takeOffList(db, nikki, { rfp_id, requirement_ids: [drafted] });
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [drafted] })).toEqual({ ok: false, message: "T-9 is off the list already. Reload the page." });
    expect(takeOffPreview(db, { rfp_id, requirement_ids: [] }).ok).toBe(false);
  });

  it("Undo brings back every row and its asks", () => {
    const { db, rfp_id, approved, drafted, asked, question, ask } = setup();
    takeOffList(db, nikki, { rfp_id, requirement_ids: [approved, drafted, asked] });
    expect(undoAct(db, "take-off-1").every((x) => x?.ok)).toBe(true);
    for (const id of [approved, drafted, asked]) expect(status(db, id)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("awaiting_response");
    expect(db.select().from(department_asks).where(eq(department_asks.department_ask_id, ask)).get()!.state).toBe("open");
  });

  it("Put back on one row brings back that row with its expert question and department ask", () => {
    const { db, rfp_id, drafted, asked, question, ask } = setup();
    takeOffList(db, nikki, { rfp_id, requirement_ids: [drafted, asked] });
    expect(putBackRow(db, { ...nikki, correlation_id: "put-back-1" }, { rfp_id, requirement_id: asked }).ok).toBe(true);
    expect(status(db, asked)).not.toBe(REMOVED_STATUS);
    expect(status(db, drafted)).toBe(REMOVED_STATUS);
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, question)).get()!.status).toBe("awaiting_response");
    expect(db.select().from(department_asks).where(eq(department_asks.department_ask_id, ask)).get()!.state).toBe("open");
  });

  it("an ask someone changed since stays as it is on Undo", () => {
    const { db, rfp_id, asked, ask } = setup();
    takeOffList(db, nikki, { rfp_id, requirement_ids: [asked] });
    const row = db.select().from(department_asks).where(eq(department_asks.department_ask_id, ask)).get()!;
    db.insert(department_asks).values({ send_id: "send-2", department_id: row.department_id, rfp_id, requirement_id: asked, sent_by: "joana" }).run();
    const results = undoAct(db, "take-off-1");
    expect(results.some((x) => x && !x.ok)).toBe(true);
    expect(db.select().from(department_asks).where(and(eq(department_asks.department_ask_id, ask))).get()!.state).toBe("taken_back");
  });
});
