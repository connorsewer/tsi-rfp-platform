import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { REVERSERS } from "@/lib/actions/reversers";
import { openDb } from "@/lib/domain/db";
import { people, requirement_links, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { setDestination } from "@/lib/extract/destinations";
import { linkMatrixRow, switchMatrix } from "@/lib/export/matrix";
import { proposalBody } from "@/lib/export/proposal/build";
import type { BodyItem } from "@/lib/export/proposal/fill";
import { applyOutlineOps, releaseRows, rowSetOut, rowsSetOut, type OutlineOp } from "./outline-ops";
import { TEMPLATE_FORMAT } from "@/lib/export/format/format";
import { documentFormat, setRfpFormat } from "./format";
import { outline, printOutline, rowBody, rowIds } from "./outline";

/** D-573: the response outline, stored, and the Word body printed from it. */

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };
const SIGNET: Principal = { person_id: "", actor_id: "extract.outline", role: "writer", via: "task", correlation_id: "c-2" };

function setup() {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: NIKKI.actor_id, name: "Nikki Parker" }).onConflictDoNothing().run();
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "MDTA Collections", issuer_name: "MDTA", lifecycle_state: "drafting" }).returning().get();
  const rfp_id = rfp.rfp_id;
  let n = 0;
  const row = (kind: "question" | "heading" | "instruction" | "lead_in", text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal: n++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory", ...extra })
      .returning()
      .get();
  const tabA = row("heading", "Tab A: Transmittal Letter", { source_label: "A" });
  const qA = row("question", "Provide a transmittal letter.", { source_label: "A.1" });
  const tabB = row("heading", "Tab B: Technical Response", { source_label: "B" });
  const hidden = row("heading", "Background", { source_label: "B.1", heading_level: 2, heading_print: "hidden" });
  const lead = row("lead_in", "Answer each item below in order.", { source_label: "B.1.a" });
  const qB1 = row("question", "Describe your collection process.", { source_label: "B.1.1" });
  const inside = row("heading", "Payments and Records", { source_label: "B.2", heading_level: 2, heading_print: "inside" });
  const payments = row("instruction", "The Contractor shall process payments daily.", { source_label: "B.2.1" });
  const records = row("instruction", "The Contractor shall keep records for seven years.", { source_label: "B.2.2" });
  const qB2 = row("question", "Payments and records", { source_label: "B.2.3", question_print: false });
  const tabC = row("heading", "Tab C: Forms", { source_label: "C" });
  const qForm = row("question", "Sign the bid affidavit.", { source_label: "C.1" });
  const qSheet = row("question", "Fill in the price sheet.", { source_label: "C.2", answer_slot: { sheet: "Price", cell: "B2" } });
  const tabD = row("heading", "Tab D: Other", { source_label: "D" });
  const qD = row("question", "Anything else?", { source_label: "D.1" });
  setDestination(db, NIKKI, { rfp_id, requirement_id: qForm.requirement_id, destination: "buyer_form" });
  setDestination(db, NIKKI, { rfp_id, requirement_id: qSheet.requirement_id, destination: "spreadsheet" });
  switchMatrix(db, NIKKI, { rfp_id, on: true, after_requirement_id: tabB.requirement_id });
  db.insert(response_items).values({ rfp_id, requirement_id: qB1.requirement_id, version: 1, status: "approved", response_text: "TSI works each account." }).run();
  db.insert(response_items).values({ rfp_id, requirement_id: qD.requirement_id, version: 1, status: "drafted", response_text: "Not yet approved." }).run();
  return { db, rfp_id, tabA, qA, tabB, hidden, lead, qB1, inside, payments, records, qB2, tabC, qForm, qSheet, tabD, qD };
}

const shape = (body: BodyItem[]) =>
  body.map((b) => (b.kind === "heading" ? `H${b.level}${b.inside ? ` inside ${b.inside}` : ""} ${b.text}` : b.kind === "matrix" ? `MATRIX ${b.level}` : b.kind === "lead_in" ? `LEAD ${b.text}` : `${b.kind === "form" ? "FORM" : "Q"} ${b.label}${"answer_only" in b && b.answer_only ? " (answer only)" : ""}`));

const lastEvent = (db: ReturnType<typeof setup>["db"]) => db.select().from(workflow_events).where(eq(workflow_events.event_type, "outline.changed")).all().at(-1)!;
const undo = (db: ReturnType<typeof setup>["db"]) => REVERSERS["outline.changed"]!(db, lastEvent(db), { principal: NIKKI, undoes_turn: "turn-1" });

describe("the outline read from the RFP's rows (D-573)", () => {
  it("is the Word body as it prints today: headings once, lead-ins, form lines, the matrix after the chosen tab", () => {
    const s = setup();
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))).toEqual([
      "H1 A Tab A: Transmittal Letter",
      "Q A.1",
      "H1 B Tab B: Technical Response",
      "LEAD Answer each item below in order.",
      "Q B.1.1",
      "H2 inside 1 B.2 Payments and Records",
      "Q B.2.3 (answer only)",
      "MATRIX 1",
      "H1 C Tab C: Forms",
      "FORM C.1",
      "H1 D Tab D: Other",
      "Q D.1",
    ]);
  });

  it("nests each item under its section, and keeps the same ids on every read", () => {
    const s = setup();
    const a = outline(s.db, s.rfp_id);
    expect(a.stored).toBe(false);
    expect(a.deliverables.map((d) => [d.kind, d.name])).toEqual([["narrative_word", "Response"]]);
    const items = a.deliverables[0].items;
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(rowIds.answer(s.qB1.requirement_id))!.parent_id).toBe(rowIds.section(s.tabB.requirement_id));
    expect(byId.get(rowIds.section(s.inside.requirement_id))!.parent_id).toBe(rowIds.section(s.tabB.requirement_id));
    expect(byId.get(rowIds.answer(s.qB2.requirement_id))).toMatchObject({ parent_id: rowIds.section(s.inside.requirement_id), print_words: false, by: "rows" });
    expect(byId.get(rowIds.form(s.qForm.requirement_id))).toMatchObject({ kind: "fixed_part", fixed_type: "form" });
    expect(byId.get(rowIds.matrix(s.rfp_id))).toMatchObject({ parent_id: null, fixed_type: "matrix" });
    // The spreadsheet's question is not in the narrative, and a hidden heading is no section.
    expect(byId.has(rowIds.answer(s.qSheet.requirement_id))).toBe(false);
    expect(byId.has(rowIds.section(s.hidden.requirement_id))).toBe(false);
    expect(outline(s.db, s.rfp_id)).toEqual(a);
  });

  it("names the rows an answer covers: its question's compliance matrix links", () => {
    const s = setup();
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.qB2.requirement_id });
    const a = outline(s.db, s.rfp_id).deliverables[0].items.find((i) => i.id === rowIds.answer(s.qB2.requirement_id))!;
    expect(a.covers).toEqual([s.payments.requirement_id]);
  });
});

describe("changing the outline (D-573)", () => {
  it("stores the outline from the rows on the first change, and the Word body prints the same from it", () => {
    const s = setup();
    const before = rowBody(s.db, s.rfp_id, "approved");
    const r = applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set", item: { id: rowIds.section(s.tabD.requirement_id) }, words: "D Other" }, { op: "set", item: { id: rowIds.section(s.tabD.requirement_id) }, words: "D Tab D: Other" }] });
    // Setting the words back to what they were changes nothing, so nothing is stored.
    expect(r.ok).toBe(false);
    expect(outline(s.db, s.rfp_id).stored).toBe(false);
    const done = applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set", item: { id: rowIds.answer(s.qD.requirement_id) }, label: "D.1" }, { op: "set", item: { id: rowIds.lead_in(s.lead.requirement_id) }, words: "Answer each item below in order." }, { op: "add_deliverable", key: "sec", kind: "supporting_document", name: "Security plan" }] });
    expect(done.ok).toBe(true);
    const stored = outline(s.db, s.rfp_id);
    expect(stored.stored).toBe(true);
    expect(stored.deliverables.map((d) => d.name)).toEqual(["Response", "Security plan"]);
    expect(stored.deliverables[1].id).toBe(done.ids.sec);
    expect(printOutline(s.db, s.rfp_id, stored.deliverables[0].items, "approved")).toEqual(before);
    // Read from the rows, nobody changed them; the new document is Nikki's.
    expect(stored.deliverables[0].items.every((i) => i.by === "rows")).toBe(true);
  });

  it("moves an answer to another document and adds a section, all in one step that one Undo takes back", () => {
    const s = setup();
    const r = applyOutlineOps(s.db, SIGNET, {
      rfp_id: s.rfp_id,
      ops: [
        { op: "add_deliverable", key: "plan", kind: "supporting_document", name: "Security plan" },
        { op: "add", key: "sec", deliverable: { key: "plan" }, parent: null, position: 0, kind: "section", words: "1 Approach" },
        { op: "move", item: { id: rowIds.answer(s.qB1.requirement_id) }, deliverable: { key: "plan" }, parent: { key: "sec" }, position: 0 },
        { op: "add", key: "new", deliverable: { id: rowIds.deliverable(s.rfp_id) }, parent: { id: rowIds.section(s.tabB.requirement_id) }, position: 0, kind: "answer", words: "Payments", covers: [s.payments.requirement_id, s.records.requirement_id] },
      ],
    });
    expect(r).toMatchObject({ ok: true });
    const o = outline(s.db, s.rfp_id);
    const plan = o.deliverables.find((d) => d.id === r.ids.plan)!;
    expect(plan.items.map((i) => [i.words, i.parent_id, i.by])).toEqual([
      ["1 Approach", null, "signet"],
      ["Describe your collection process.", r.ids.sec, "signet"],
    ]);
    // An answer with no question row keeps its covers itself, and prints nothing until it has one.
    const added = o.deliverables[0].items.find((i) => i.id === r.ids.new)!;
    expect(added).toMatchObject({ requirement_id: null, covers: [s.payments.requirement_id, s.records.requirement_id], position: 0 });
    expect(shape(printOutline(s.db, s.rfp_id, o.deliverables[0].items, "latest"))).not.toContain("Q B.1.1");
    expect(s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "outline.changed")).all()).toHaveLength(1);

    expect(undo(s.db)).toEqual({ ok: true });
    expect(outline(s.db, s.rfp_id).stored).toBe(false);
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))).toContain("Q B.1.1");
  });

  it("covers rows through the answer's question, so its draft reads them and Undo takes the links off", () => {
    const s = setup();
    const r = applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "cover", item: { id: rowIds.answer(s.qB2.requirement_id) }, requirement_ids: [s.payments.requirement_id, s.records.requirement_id] }] });
    expect(r.ok).toBe(true);
    const standing = () => s.db.select().from(requirement_links).where(and(eq(requirement_links.answered_by_requirement_id, s.qB2.requirement_id))).all().filter((l) => !l.removed_at).length;
    expect(standing()).toBe(2);
    expect(undo(s.db)).toEqual({ ok: true });
    expect(standing()).toBe(0);
  });

  it("leaves a change in place when someone changed the outline since", () => {
    const s = setup();
    applyOutlineOps(s.db, SIGNET, { rfp_id: s.rfp_id, ops: [{ op: "set", item: { id: rowIds.section(s.tabD.requirement_id) }, words: "D Closing" }] });
    const first = lastEvent(s.db);
    applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set", item: { id: rowIds.section(s.tabD.requirement_id) }, words: "D Last words" }] });
    expect(REVERSERS["outline.changed"]!(s.db, first, { principal: NIKKI, undoes_turn: "turn-1" })).toMatchObject({ ok: false });
    expect(outline(s.db, s.rfp_id).deliverables[0].items.find((i) => i.id === rowIds.section(s.tabD.requirement_id))!.words).toBe("D Last words");
  });

  it("keeps a removal when the question has another answer since, so the answer never prints twice (D-613)", () => {
    const s = setup();
    const tabD = { id: rowIds.section(s.tabD.requirement_id) };
    applyOutlineOps(s.db, SIGNET, { rfp_id: s.rfp_id, ops: [{ op: "set", item: tabD, words: "D Other" }] });
    applyOutlineOps(s.db, SIGNET, { rfp_id: s.rfp_id, ops: [{ op: "remove", item: { id: rowIds.answer(s.qD.requirement_id) } }] });
    const removal = lastEvent(s.db);
    const again = applyOutlineOps(s.db, SIGNET, {
      rfp_id: s.rfp_id,
      // Under another section, so only the question it answers is shared with the removed answer, never its place.
      ops: [{ op: "add", key: "again", deliverable: { id: rowIds.deliverable(s.rfp_id) }, parent: { id: rowIds.section(s.tabA.requirement_id) }, position: 0, kind: "answer", words: "Anything else?", requirement_id: s.qD.requirement_id }],
    });
    expect(again.ok).toBe(true);
    expect(REVERSERS["outline.changed"]!(s.db, removal, { principal: SIGNET, undoes_turn: "turn-1" })).toMatchObject({ ok: false });
    expect(shape(proposalBody(s.db, s.rfp_id, "latest")).filter((l) => l === "Q D.1")).toHaveLength(1);
  });

  it("keeps a removal when an item took its place since, so no two items share a place (D-613)", () => {
    const s = setup();
    const tabD = { id: rowIds.section(s.tabD.requirement_id) };
    applyOutlineOps(s.db, SIGNET, { rfp_id: s.rfp_id, ops: [{ op: "set", item: tabD, words: "D Other" }] });
    applyOutlineOps(s.db, SIGNET, { rfp_id: s.rfp_id, ops: [{ op: "remove", item: { id: rowIds.answer(s.qD.requirement_id) } }] });
    const removal = lastEvent(s.db);
    applyOutlineOps(s.db, SIGNET, { rfp_id: s.rfp_id, ops: [{ op: "add", key: "note", deliverable: { id: rowIds.deliverable(s.rfp_id) }, parent: tabD, position: 0, kind: "section", words: "A note" }] });
    expect(REVERSERS["outline.changed"]!(s.db, removal, { principal: SIGNET, undoes_turn: "turn-1" })).toMatchObject({ ok: false });
    const under = outline(s.db, s.rfp_id).deliverables[0].items.filter((i) => i.parent_id === tabD.id);
    expect(new Set(under.map((i) => i.position)).size).toBe(under.length);
  });

  it("refuses a step that breaks the outline, and changes nothing", () => {
    const s = setup();
    const bad = [
      { op: "add", key: "x", deliverable: { id: rowIds.deliverable(s.rfp_id) }, parent: { id: rowIds.answer(s.qA.requirement_id) }, position: 0, kind: "section", words: "Inside an answer" },
      { op: "add", key: "x", deliverable: { id: rowIds.deliverable(s.rfp_id) }, parent: null, position: 0, kind: "fixed_part", words: "Letter" },
      { op: "add", key: "x", deliverable: { id: rowIds.deliverable(s.rfp_id) }, parent: null, position: 0, kind: "answer", words: "Again", requirement_id: s.qA.requirement_id },
      { op: "move", item: { id: rowIds.section(s.tabB.requirement_id) }, parent: { id: rowIds.section(s.inside.requirement_id) }, position: 0 },
      { op: "cover", item: { id: rowIds.answer(s.qA.requirement_id) }, requirement_ids: [s.tabB.requirement_id] },
      { op: "remove", item: { key: "nobody" } },
    ] as OutlineOp[];
    for (const op of bad) {
      const r = applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "add_deliverable", key: "d", kind: "portal", name: "Portal" }, op] });
      expect(r.ok, JSON.stringify(op)).toBe(false);
      expect(outline(s.db, s.rfp_id).stored).toBe(false);
    }
    expect(s.db.select().from(requirement_links).all()).toHaveLength(0);
  });

  it("gives a document its own format, which the export prints in, and Undo takes it back to the RFP's (D-575)", () => {
    const s = setup();
    const arial = { font: "Arial", size_pt: 12, size_scope: "body_text", line_spacing: null, margins_in: null } as const;
    const times = { ...arial, font: "Times New Roman" } as const;
    setRfpFormat(s.db, NIKKI, { rfp_id: s.rfp_id, format: arial, by: "person" });
    expect(documentFormat(s.db, s.rfp_id)).toEqual({ format: arial, from: "rfp" });

    const r = applyOutlineOps(s.db, NIKKI, {
      rfp_id: s.rfp_id,
      ops: [
        { op: "add_deliverable", key: "plan", kind: "supporting_document", name: "Security plan", format: times },
        { op: "set_deliverable", deliverable: { id: rowIds.deliverable(s.rfp_id) }, name: "Technical response", format: times },
      ],
    });
    expect(r).toMatchObject({ ok: true });
    const o = outline(s.db, s.rfp_id);
    expect(o.deliverables.map((d) => [d.name, d.format?.font])).toEqual([
      ["Technical response", "Times New Roman"],
      ["Security plan", "Times New Roman"],
    ]);
    expect(documentFormat(s.db, s.rfp_id)).toEqual({ format: times, from: "document" });
    expect(documentFormat(s.db, s.rfp_id, r.ids.plan)).toEqual({ format: times, from: "document" });

    // A null format takes the RFP's again, and Undo gives the document its own back.
    expect(applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set_deliverable", deliverable: { id: r.ids.plan }, format: null }] }).ok).toBe(true);
    expect(documentFormat(s.db, s.rfp_id, r.ids.plan)).toEqual({ format: arial, from: "rfp" });
    expect(undo(s.db)).toEqual({ ok: true });
    expect(documentFormat(s.db, s.rfp_id, r.ids.plan)).toEqual({ format: times, from: "document" });
  });

  it("takes a document's format back with the step that set it, so the export prints in the RFP's again (D-575)", () => {
    const s = setup();
    const times = { font: "Times New Roman", size_pt: 12, size_scope: "body_text", line_spacing: null, margins_in: null } as const;
    applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set_deliverable", deliverable: { id: rowIds.deliverable(s.rfp_id) }, format: times }] });
    expect(documentFormat(s.db, s.rfp_id).from).toBe("document");
    expect(undo(s.db)).toEqual({ ok: true });
    expect(outline(s.db, s.rfp_id).stored).toBe(false);
    expect(documentFormat(s.db, s.rfp_id)).toEqual({ format: TEMPLATE_FORMAT, from: "rfp" });
  });

  it("refuses a format on a buyer's file, which keeps its own (D-575)", () => {
    const s = setup();
    const format = { font: "Arial", size_pt: 12, size_scope: "body_text", line_spacing: null, margins_in: null } as const;
    const added = applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "add_deliverable", key: "sheet", kind: "buyer_spreadsheet", name: "Price sheet", format }] });
    expect(added.ok).toBe(false);
    const sheet = applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "add_deliverable", key: "sheet", kind: "buyer_spreadsheet", name: "Price sheet" }] });
    expect(applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set_deliverable", deliverable: { id: sheet.ids.sheet }, format }] })).toMatchObject({ ok: false, message: "Only a Word file TSI writes takes a document format. A buyer's file keeps its own." });
  });

  it("keeps the rows a person or Signet set out through Read again, and lets go of rows only read from the RFP", () => {
    const s = setup();
    applyOutlineOps(s.db, NIKKI, { rfp_id: s.rfp_id, ops: [{ op: "set", item: { id: rowIds.answer(s.qD.requirement_id) }, words: "Anything else TSI offers?" }] });
    expect(rowsSetOut(s.db, s.rfp_id)).toEqual([s.qD.requirement_id]);
    expect(rowSetOut(s.db, s.qA.requirement_id)).toBe(false);
    releaseRows(s.db, [s.qA.requirement_id]);
    s.db.delete(requirements).where(eq(requirements.requirement_id, s.qA.requirement_id)).run();
    const items = outline(s.db, s.rfp_id).deliverables[0].items;
    expect(items.some((i) => i.id === rowIds.answer(s.qA.requirement_id))).toBe(false);
    expect(items.find((i) => i.id === rowIds.answer(s.qD.requirement_id))).toMatchObject({ words: "Anything else TSI offers?", by: "person" });
  });
});
