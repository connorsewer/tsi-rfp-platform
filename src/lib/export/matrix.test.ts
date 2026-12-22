import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { matrix_notes, requirement_gates, requirement_links, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { buyerMatrix, linkMatrixRow, matrixPrintsAny, printedMatrix, linkSuggestions, MATRIX_REVERSERS, printsRow, setMatrixComply, setMatrixPrint, switchMatrix, unlinkMatrixRow } from "./matrix";
import { approveNote, editNote, latestNotes, writeNoteVersion } from "./matrix-notes";
import { notesToDraft } from "./matrix-draft";
import { submissionChecklist } from "./submission";

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };
const ASK: Principal = { ...NIKKI, via: "ask", correlation_id: "turn-1", turn_id: "turn-1" };

/** NJNG's shape: a Scope heading with two instructions, a question that answers one, a date, and Exhibit D. */
function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "NJNG AR Collection", issuer_name: "NJNG", lifecycle_state: "drafting" }).returning().get();
  let n = 0;
  const row = (kind: "question" | "heading" | "instruction", text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory", ...extra })
      .returning()
      .get();
  const scope = row("heading", "Collection Services", { source_label: "1" });
  const skip = row("instruction", "Account research, customer location services, and skip tracing.", { source_label: "1.3" });
  const payments = row("instruction", "Processing and monitoring of customer payments.", { source_label: "1.4" });
  const sla = row("instruction", "Placement acknowledgment and account availability.", { source_label: "8.1", mandatory_level: "requested" });
  const date = row("instruction", "Proposals due Friday, November 20, 2026.", { source_label: "#140", mandatory_level: "informational" });
  const cs4 = row("question", "Describe how you process customer payments.", { source_label: "CS 4" });
  const exhibit = row("heading", "Exhibit D: Implementation Plan");
  return { db, rfp_id: rfp.rfp_id, scope, skip, payments, sla, date, cs4, exhibit };
}

describe("the compliance matrix (D-298)", () => {
  it("is off until a person turns it on, and remembers where it prints", () => {
    const s = setup();
    expect(buyerMatrix(s.db, s.rfp_id).settings.on).toBe(false);
    expect(switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true, after_requirement_id: s.exhibit.requirement_id })).toMatchObject({ ok: true });
    expect(buyerMatrix(s.db, s.rfp_id).settings).toMatchObject({ on: true, after: { requirement_id: s.exhibit.requirement_id }, by: "nikki.parker" });
    // A question isn't a place for it.
    expect(switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true, after_requirement_id: s.cs4.requirement_id }).ok).toBe(false);
    // Off keeps the place.
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: false });
    expect(buyerMatrix(s.db, s.rfp_id).settings).toMatchObject({ on: false, after: { requirement_id: s.exhibit.requirement_id } });
  });

  it("prints mandatory, scored and requested rows by default, and a person's tick wins", () => {
    const s = setup();
    expect([s.skip, s.sla, s.date].map(printsRow)).toEqual([true, true, false]);
    setMatrixPrint(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.date.requirement_id, print: true });
    setMatrixPrint(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, print: false });
    const rows = new Map(buyerMatrix(s.db, s.rfp_id).rows.map((r) => [r.id, r]));
    expect([rows.get(s.date.requirement_id)?.print, rows.get(s.skip.requirement_id)?.print, rows.get(s.skip.requirement_id)?.print_default]).toEqual([true, false, false]);
    // A heading isn't a row.
    expect(setMatrixPrint(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.exhibit.requirement_id, print: true }).ok).toBe(false);
  });

  it("says a matrix prints nothing exactly when the built matrix has no rows", () => {
    const s = setup();
    switchMatrix(s.db, { person_id: "p-w", actor_id: "former.writer", role: "writer", via: "button", correlation_id: "c-w" }, { rfp_id: s.rfp_id, on: true });
    const agrees = () => expect(matrixPrintsAny(s.db, s.rfp_id)).toBe(printedMatrix(s.db, s.rfp_id)!.rows.length > 0);
    const print = (id: string, matrix_print: boolean | null) => s.db.update(requirements).set({ matrix_print }).where(eq(requirements.requirement_id, id)).run();
    agrees();
    for (const r of [s.skip, s.payments, s.sla, s.cs4]) print(r.requirement_id, false);
    agrees();
    // A heading a person ticked is still not a matrix row; an informational row a person ticked is.
    print(s.exhibit.requirement_id, true);
    agrees();
    print(s.date.requirement_id, true);
    agrees();
  });

  it("never says Yes while the row's gate is undecided (D-271)", () => {
    const s = setup();
    s.db.insert(requirement_gates).values({ rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, gate_category: "license", system_classification: "pass_candidate", system_rationale: "A state license.", confidence: 0.8, final_disposition: "unresolved" }).run();
    expect(setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, comply: "yes" })).toMatchObject({ ok: false, message: expect.stringContaining("gate is not decided") });
    expect(setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, comply: "exception" }).ok).toBe(true);
    expect(buyerMatrix(s.db, s.rfp_id).rows.find((r) => r.id === s.skip.requirement_id)).toMatchObject({ comply: "exception", comply_hold: expect.any(String) });
  });

  it("prints a heading it links to without the RFP's trailing colon (D-416)", () => {
    const s = setup();
    s.db.update(requirements).set({ requirement_text: "Exhibit D: Implementation Plan:" }).where(eq(requirements.requirement_id, s.exhibit.requirement_id)).run();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.sla.requirement_id, answered_by: s.exhibit.requirement_id });
    expect(buyerMatrix(s.db, s.rfp_id).rows.find((r) => r.id === s.sla.requirement_id)?.links[0].ref).toBe("Exhibit D: Implementation Plan:");
    expect(printedMatrix(s.db, s.rfp_id)!.rows.find((r) => r.id === s.sla.requirement_id)?.where).toEqual([{ ref: "Exhibit D: Implementation Plan", target_id: s.exhibit.requirement_id }]);
  });

  it("links a row to the question or heading that answers it, and keeps a link taken off in the record", () => {
    const s = setup();
    expect(linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id })).toMatchObject({ ok: true, message: "1.4 is answered by CS 4." });
    expect(linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.sla.requirement_id, answered_by: s.exhibit.requirement_id }).ok).toBe(true);
    expect(linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.payments.requirement_id }).ok).toBe(false);
    expect(linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.skip.requirement_id }).ok).toBe(false);
    const m = buyerMatrix(s.db, s.rfp_id);
    expect(m.rows.find((r) => r.id === s.payments.requirement_id)).toMatchObject({ place: "linked", links: [{ ref: "CS 4", kind: "question" }] });
    expect(m.rows.find((r) => r.id === s.sla.requirement_id)?.links[0]).toMatchObject({ ref: "Exhibit D: Implementation Plan", kind: "heading" });
    const link = s.db.select().from(requirement_links).where(eq(requirement_links.requirement_id, s.payments.requirement_id)).get()!;
    expect(unlinkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, link_id: link.link_id }).ok).toBe(true);
    expect(s.db.select().from(requirement_links).where(eq(requirement_links.link_id, link.link_id)).get()).toMatchObject({ removed_by: "nikki.parker" });
    expect(buyerMatrix(s.db, s.rfp_id).rows.find((r) => r.id === s.payments.requirement_id)?.place).toBe("none");
  });

  it("puts a link Ask took off back on Undo, while nobody has changed it since", () => {
    const s = setup();
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id });
    const link = s.db.select().from(requirement_links).get()!;
    unlinkMatrixRow(s.db, ASK, { rfp_id: s.rfp_id, link_id: link.link_id });
    const e = s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.matrix_link_removed")).get()!;
    expect(MATRIX_REVERSERS["requirement.matrix_link_removed"](s.db, e, { principal: ASK, undoes_turn: "turn-1" })).toEqual({ ok: true });
    expect(s.db.select().from(requirement_links).get()).toMatchObject({ removed_at: null });
    expect(MATRIX_REVERSERS["requirement.matrix_link_removed"](s.db, e, { principal: ASK, undoes_turn: "turn-1" }).ok).toBe(false);
  });

  it("drafts notes only for printing instructions nothing answers, and prints them once a person approves", () => {
    const s = setup();
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id });
    expect(notesToDraft(s.db, s.rfp_id).sort()).toEqual([s.skip.requirement_id, s.sla.requirement_id].sort());
    expect(writeNoteVersion(s.db, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, note_text: "TSI skip-traces only accounts NJNG authorizes.", by: null, correlation_id: "c" }).ok).toBe(true);
    expect(notesToDraft(s.db, s.rfp_id)).toEqual([s.sla.requirement_id]);
    expect(buyerMatrix(s.db, s.rfp_id).notes_open).toBe(2);
    // Ask, or an agent, can't approve: AI never approves what goes to the buyer.
    expect(approveNote(s.db, ASK, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, version: 1 }).ok).toBe(false);
    expect(approveNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, version: 1 })).toMatchObject({ ok: true });
    expect(buyerMatrix(s.db, s.rfp_id).notes_open).toBe(1);
    // An edit is a new version that waits again, and approving the old one refuses.
    expect(editNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, note_text: "TSI skip-traces only authorized accounts.", open: 1 }).ok).toBe(true);
    expect(latestNotes(s.db, s.rfp_id).get(s.skip.requirement_id)).toMatchObject({ version: 2, status: "drafted", edited_by: "nikki.parker" });
    expect(approveNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, version: 1 }).ok).toBe(false);
    // An edit against a version that's no longer the latest refuses.
    expect(editNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, note_text: "Other words.", open: 1 }).ok).toBe(false);
  });

  it("blocks Submit while the matrix is on and a row lacks approved notes or Comply", () => {
    const s = setup();
    expect(submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "printed_matrix")).toBeUndefined();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    expect(submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "printed_matrix")).toMatchObject({ ok: false, blocking: true });
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id });
    for (const r of [s.skip, s.sla]) {
      writeNoteVersion(s.db, { rfp_id: s.rfp_id, requirement_id: r.requirement_id, note_text: "How TSI meets it.", by: null, correlation_id: "c" });
      approveNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: r.requirement_id, version: 1 });
    }
    for (const r of [s.skip, s.payments, s.sla, s.cs4]) setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: r.requirement_id, comply: "yes" });
    expect(submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "printed_matrix")).toMatchObject({ ok: true });
  });

  it("marks a Yes whose gate came after it, or failed, and holds Submit until a person sets Comply again (D-271)", () => {
    const s = setup();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, comply: "yes" });
    expect(buyerMatrix(s.db, s.rfp_id).stale_yes).toBe(0);
    s.db.insert(requirement_gates).values({ rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, gate_category: "license", system_classification: "pass_candidate", system_rationale: "A state license.", confidence: 0.8, final_disposition: "unresolved" }).run();
    const m = buyerMatrix(s.db, s.rfp_id);
    expect([m.stale_yes, m.rows.find((r) => r.id === s.skip.requirement_id)?.comply_stale]).toEqual([1, true]);
    expect(submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "printed_matrix")?.detail).toContain("1 row says Yes although its gate is not met");
    s.db.update(requirement_gates).set({ final_disposition: "fail" }).where(eq(requirement_gates.requirement_id, s.skip.requirement_id)).run();
    expect(buyerMatrix(s.db, s.rfp_id).rows.find((r) => r.id === s.skip.requirement_id)).toMatchObject({ comply_stale: true, comply_hold: expect.stringContaining("not met") });
    setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, comply: "exception" });
    expect(buyerMatrix(s.db, s.rfp_id).stale_yes).toBe(0);
  });

  it("keeps a re-read from deleting rows a link or notes stand on", () => {
    const s = setup();
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id });
    writeNoteVersion(s.db, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, note_text: "Words.", by: null, correlation_id: "c" });
    const touched = touchedRequirementIds(s.db, s.rfp_id);
    for (const r of [s.payments, s.cs4, s.skip]) expect(touched.has(r.requirement_id)).toBe(true);
    expect(s.db.select().from(matrix_notes).all()).toHaveLength(1);
  });

  it("suggests the questions D-121's read placed an instruction in, as dashed links", () => {
    const s = setup();
    const suggested = linkSuggestions(s.db, s.rfp_id, { [s.payments.requirement_id]: { where: "Answer CS 4" }, [s.skip.requirement_id]: { where: "Answer 9.9" } });
    expect(suggested.get(s.payments.requirement_id)).toEqual([{ answered_by: s.cs4.requirement_id, ref: "CS 4" }]);
    expect(suggested.has(s.skip.requirement_id)).toBe(false);
  });
});
