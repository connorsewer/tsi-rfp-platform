import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, expert_documents, package_items, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { joinRows, joinWithNext } from "./edit";
import { headingPaths, inDocumentOrder } from "./outline";
import { joinPreview } from "./requirement-previews";
import { unjoinRows } from "./requirement-undo";

/** D-282: a run picked on the page made one row, and taken back from its toast. Undo this turn is held in `ask/undo.test.ts`. */
function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "UCLA", issuer_name: "UCLA", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, text: string, kind: string, label: string | null) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", mandatory_level: "mandatory", source_label: label, source_reference_ids: [`ref-${ordinal}`] }).returning().get();
  const heading = row(0, "Insurance", "heading", "7");
  const a = row(1, "Supplier shall maintain", "instruction", "7.1");
  const b = row(2, "general liability insurance of", "instruction", null);
  const c = row(3, "not less than $5,000,000 per occurrence.", "instruction", null);
  const d = row(4, "Describe your claims history.", "question", "7.2");
  return { db, rfp_id: rfp.rfp_id, heading, a, b, c, d };
}

const texts = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((r) => r.requirement_text);
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };

describe("joinRows", () => {
  it("makes a run one row: the top keeps its id and takes the others' words and citations, in list order, whatever order they were picked in", () => {
    const { db, rfp_id, a, b, c } = setup();
    const r = joinRows(db, { rfp_id, requirement_ids: [c.requirement_id, a.requirement_id, b.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "3 rows joined into 7.1.", requirement_id: a.requirement_id });
    expect(texts(db, rfp_id)).toEqual(["Insurance", "Supplier shall maintain general liability insurance of not less than $5,000,000 per occurrence.", "Describe your claims history."]);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, a.requirement_id)).get()?.source_reference_ids).toEqual(["ref-1", "ref-2", "ref-3"]);
    const events = db.select().from(workflow_events).all();
    expect(events.map((e) => e.event_type)).toEqual(["requirement.edited", "requirement.removed", "requirement.removed"]);
    expect(new Set(events.map((e) => e.correlation_id))).toEqual(new Set([r.batch]));
  });

  it("refuses two rows that each have work on them, and a single row, changing nothing", () => {
    const { db, rfp_id, a, b, d } = setup();
    for (const r of [a, d]) db.insert(response_items).values({ rfp_id, requirement_id: r.requirement_id, response_text: "None in five years.", edited_by: "joana" }).run();
    const join = (ids: string[]) => joinRows(db, { rfp_id, requirement_ids: ids, actor_id: "nikki.parker" }).message;
    expect(join([a.requirement_id, b.requirement_id, d.requirement_id])).toBe("7.1 and 7.2 each have a draft answer or an expert question, and only one can keep it. Join the other rows into one of them.");
    expect(join([b.requirement_id])).toBe("Pick two or more rows to join.");
    expect(db.select().from(workflow_events).all()).toHaveLength(0);
  });

  it("joins rows that are not next to each other: the rows between stay where they are, and one Undo puts it back (D-569)", () => {
    const { db, rfp_id, a, b, c } = setup();
    const before = texts(db, rfp_id);
    const r = joinRows(db, { rfp_id, requirement_ids: [c.requirement_id, a.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 rows joined into 7.1.", requirement_id: a.requirement_id });
    expect(texts(db, rfp_id)).toEqual(["Insurance", "Supplier shall maintain not less than $5,000,000 per occurrence.", b.requirement_text, "Describe your claims history."]);
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(texts(db, rfp_id)).toEqual(before);
  });

  it("keeps the row with work on it, at its own place, with every row's words in list order (D-569)", () => {
    const { db, rfp_id, c, d } = setup();
    db.insert(response_items).values({ rfp_id, requirement_id: d.requirement_id, response_text: "None in five years.", edited_by: "joana" }).run();
    const r = joinRows(db, { rfp_id, requirement_ids: [c.requirement_id, d.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 rows joined into 7.2.", requirement_id: d.requirement_id });
    const kept = db.select().from(requirements).where(eq(requirements.requirement_id, d.requirement_id)).get()!;
    expect(kept).toMatchObject({ kind: "question", source_label: "7.2" });
    expect(kept.requirement_text.indexOf("not less than")).toBeLessThan(kept.requirement_text.indexOf("Describe your claims history."));
    expect(texts(db, rfp_id)).toHaveLength(4);
  });

  it("keeps the question when no row has work, so it stays a question (D-569)", () => {
    const { db, rfp_id, heading, b, d } = setup();
    const r = joinRows(db, { rfp_id, requirement_ids: [heading.requirement_id, b.requirement_id, d.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "3 rows joined into 7.2.", requirement_id: d.requirement_id });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, d.requirement_id)).get()).toMatchObject({ kind: "question" });
  });

  it("does not put the kept row's own number in its words when it is not the first row (D-569)", () => {
    const { db, rfp_id, a, d } = setup();
    db.insert(response_items).values({ rfp_id, requirement_id: d.requirement_id, response_text: "None in five years.", edited_by: "joana" }).run();
    joinRows(db, { rfp_id, requirement_ids: [a.requirement_id, d.requirement_id], actor_id: "nikki.parker" });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, d.requirement_id)).get()?.requirement_text).toBe("7.1 Supplier shall maintain Describe your claims history.");
  });

  it("joins a heading and a row of another kind into that row, from Join with next and Ask's preview too (D-569)", () => {
    const { db, rfp_id, heading, a } = setup();
    expect(joinPreview(db, { rfp_id, requirement_id: heading.requirement_id, next_id: a.requirement_id })).toMatchObject({ says: 'Join 7 into 7.1, so it reads: "7 Insurance Supplier shall maintain". 7.1 stays an instruction' });
    const r = joinWithNext(db, { rfp_id, requirement_id: heading.requirement_id, next_id: a.requirement_id, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 rows joined into 7.1.", requirement_id: a.requirement_id });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, a.requirement_id)).get()).toMatchObject({ kind: "instruction", source_label: "7.1" });
  });

  it("joins rows however long they are together, from Join rows and Join with next, and Undo takes it back (D-577)", () => {
    const { db, rfp_id, a, b, c, d } = setup();
    const table = `Report Name | Description | Frequency\n${"Placement Acknowledgement Summary | These reports provide confirmation of receipt. | Within 24 hours\n".repeat(80)}`;
    db.update(requirements).set({ requirement_text: table, normalized_requirement: table }).where(eq(requirements.requirement_id, b.requirement_id)).run();
    const before = texts(db, rfp_id);
    const r = joinRows(db, { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, requirement_id: a.requirement_id });
    expect(texts(db, rfp_id)[1].length).toBeGreaterThan(8000);
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(texts(db, rfp_id)).toEqual(before);
    expect(joinPreview(db, { rfp_id, requirement_id: b.requirement_id, next_id: c.requirement_id })).toMatchObject({ says: expect.stringContaining("Join") });
    expect(joinWithNext(db, { rfp_id, requirement_id: b.requirement_id, next_id: c.requirement_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(d.requirement_id).toBeTruthy();
  });

  it("is taken back from the page's toast: the rows are separate again, once, until someone changes the kept row", () => {
    const { db, rfp_id, a, b, c } = setup();
    const before = texts(db, rfp_id);
    const r = joinRows(db, { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id, c.requirement_id], actor_id: "nikki.parker" });
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! })).toEqual({ ok: true, message: "7.1 and the 2 rows joined into it are separate again." });
    expect(texts(db, rfp_id)).toEqual(before);
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).message).toBe("That join is already undone.");

    const again = joinRows(db, { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], actor_id: "nikki.parker" });
    db.update(requirements).set({ requirement_text: "Supplier shall maintain general liability insurance." }).where(eq(requirements.requirement_id, a.requirement_id)).run();
    expect(unjoinRows(db, nikki, { rfp_id, batch: again.batch! })).toEqual({ ok: false, message: "7.1 has changed since, so it stays as it is now." });
    expect(inDocumentOrder(db, rfp_id)).toHaveLength(4);
  });

  it("keeps the file's layout: each passage on its own line, with its bullet or number, and the joined row holds every passage (D-350)", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "State of Minnesota", issuer_name: "Direct Care and Treatment", lifecycle_state: "planning" }).returning().get().rfp_id;
    const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "joana", storage_reference: "unused/RFP.pdf" }).returning().get().package_item_id;
    const passage = (id: string, ordinal: number, text: string, body_start = 0) =>
      db.insert(document_passages).values({ passage_id: id, package_item_id: file, rfp_id, ordinal, shape: "paragraph", text, label: null, body_start, page: 10, locator: "page 10", anchor: [], style: {}, char_count: text.length }).run();
    passage("p0", 0, "The State will evaluate these requirements on a pass/fail basis.");
    passage("p1", 1, "Mandatory Requirements. The following will be considered on a pass/fail basis:");
    passage("p2", 2, "• Minimum 5 years Revenue Cycle Management experience", 2);
    passage("p3", 3, "• Submission of 2-3 references as indicated in Section 4.2.3 of this RFP.", 2);
    passage("p4", 4, "1. Work Plan for Deliverables\t200 points", 3);
    const row = (ordinal: number, text: string, passage_ids: string[], label: string | null = null) =>
      db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: "instruction", source_label: label, source_reference_ids: [], passage_ids }).returning().get();
    const rows = [
      row(0, "The State will evaluate these requirements on a pass/fail basis.", ["p0"]),
      row(1, "Mandatory Requirements. The following will be considered", ["p1"]),
      row(2, "on a pass/fail basis:", ["p1"]),
      // One bulleted passage read as two rows: the second goes on after a space, with no second bullet.
      row(3, "Minimum 5 years Revenue", ["p2"]),
      row(4, "Cycle Management experience", ["p2"]),
      row(5, "Submission of 2-3 references as indicated in Section 4.2.3 of this RFP.", ["p3"]),
      row(6, "Work Plan for Deliverables\t200 points", ["p4"], "1"),
    ];
    const r = joinRows(db, { rfp_id, requirement_ids: rows.map((x) => x.requirement_id), actor_id: "joana" });
    expect(r.ok).toBe(true);
    const joined = db.select().from(requirements).where(eq(requirements.requirement_id, rows[0].requirement_id)).get()!;
    expect(joined.requirement_text).toBe(
      [
        "The State will evaluate these requirements on a pass/fail basis.",
        "Mandatory Requirements. The following will be considered on a pass/fail basis:",
        "• Minimum 5 years Revenue Cycle Management experience",
        "• Submission of 2-3 references as indicated in Section 4.2.3 of this RFP.",
        "1. Work Plan for Deliverables\t200 points",
      ].join("\n"),
    );
    expect(joined.passage_ids).toEqual(["p0", "p1", "p2", "p3", "p4"]);
    const nikkiHere: Principal = { ...nikki, correlation_id: r.batch! };
    expect(unjoinRows(db, nikkiHere, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, rows[0].requirement_id)).get()!.passage_ids).toEqual(["p0"]);
    expect(texts(db, rfp_id)).toEqual(rows.map((x) => x.requirement_text));
  });

  it("joins a row whose file is not known with the rows around it, and rows from two files (D-391, D-569)", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "State of Minnesota", issuer_name: "Direct Care and Treatment", lifecycle_state: "planning" }).returning().get().rfp_id;
    const file = (name: string) => db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "joana", storage_reference: `unused/${name}` }).returning().get().package_item_id;
    const rfp = file("RFP.pdf");
    const exhibit = file("Exhibit A.pdf");
    const passage = (id: string, item: string, ordinal: number, text: string) =>
      db.insert(document_passages).values({ passage_id: id, package_item_id: item, rfp_id, ordinal, shape: "paragraph", text, label: null, body_start: 0, page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.length }).run();
    passage("p0", rfp, 0, "State of Minnesota");
    passage("p1", rfp, 1, "Direct Care & Treatment");
    passage("x0", exhibit, 0, "Exhibit A");
    const row = (ordinal: number, text: string, passage_ids: string[]) =>
      db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: "boilerplate", mandatory_level: "informational", source_reference_ids: [], passage_ids }).returning().get();
    const a = row(0, "State of Minnesota", ["p0"]);
    // A cover-page row whose passage a Read again replaced, with no citation left: its file is not known.
    const lost = row(1, "SWIFT Event # 2000018796", ["gone"]);
    const b = row(2, "Direct Care & Treatment", ["p1"]);
    const x = row(3, "Exhibit A", ["x0"]);
    const join = (ids: string[]) => joinRows(db, { rfp_id, requirement_ids: ids, actor_id: "joana" });
    expect(join([a.requirement_id, lost.requirement_id, b.requirement_id]).ok).toBe(true);
    expect(texts(db, rfp_id)).toEqual(["State of Minnesota\nSWIFT Event # 2000018796\nDirect Care & Treatment", "Exhibit A"]);
    expect(join([a.requirement_id, x.requirement_id]).ok).toBe(true);
    expect(texts(db, rfp_id)).toEqual(["State of Minnesota\nSWIFT Event # 2000018796\nDirect Care & Treatment\nExhibit A"]);
  });
});

/** D-564: two heading rows the read cut apart are made one heading, the section whole under it. */
describe("joining heading rows", () => {
  function headings() {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Toll Services RFP", issuer_name: "A state toll agency", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const row = (ordinal: number, text: string, kind: string, extra: { label?: string; level?: number; parent?: string } = {}) =>
      db
        .insert(requirements)
        .values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", mandatory_level: "mandatory", source_label: extra.label ?? null, heading_level: extra.level ?? null, parent_requirement_id: extra.parent ?? null, source_reference_ids: [`ref-${ordinal}`] })
        .returning()
        .get();
    const top = row(0, "2.2.1", "heading", { level: 2 });
    const title = row(1, "Scope of Work", "heading", { level: 3 });
    const q = row(2, "Describe your approach to collections.", "question", { label: "a", parent: title.requirement_id });
    return { db, rfp_id, top, title, q };
  }
  const get = (db: Db, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;

  it("makes two headings one: the top keeps its level and takes the words, the rows under the lower one stay in the section, and one Undo puts it all back", () => {
    const { db, rfp_id, top, title, q } = headings();
    const r = joinRows(db, { rfp_id, requirement_ids: [title.requirement_id, top.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 headings joined into one: 2.2.1 Scope of Work.", requirement_id: top.requirement_id });
    expect(texts(db, rfp_id)).toEqual(["2.2.1 Scope of Work", "Describe your approach to collections."]);
    expect(get(db, top.requirement_id)).toMatchObject({ kind: "heading", heading_level: 2 });
    expect(get(db, q.requirement_id).parent_requirement_id).toBe(top.requirement_id);
    const rows = inDocumentOrder(db, rfp_id);
    expect(headingPaths(rows).get(q.requirement_id)?.map((h) => h.requirement_id)).toEqual([top.requirement_id]);

    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(texts(db, rfp_id)).toEqual(["2.2.1", "Scope of Work", "Describe your approach to collections."]);
    expect(get(db, title.requirement_id)).toMatchObject({ kind: "heading", heading_level: 3 });
    expect(get(db, q.requirement_id).parent_requirement_id).toBe(title.requirement_id);
  });

  it("is the same act from a row's Join with next and from Ask's preview", () => {
    const { db, rfp_id, top, title } = headings();
    expect(JSON.stringify(joinPreview(db, { rfp_id, requirement_id: top.requirement_id, next_id: title.requirement_id }))).toContain("2.2.1 Scope of Work");
    const r = joinWithNext(db, { rfp_id, requirement_id: top.requirement_id, next_id: title.requirement_id, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, batch: expect.any(String) });
    expect(texts(db, rfp_id)[0]).toBe("2.2.1 Scope of Work");
  });

  it("keeps a lower heading's own number in its words when the top keeps another", () => {
    const { db, rfp_id, top, title } = headings();
    db.update(requirements).set({ source_label: "2.2", requirement_text: "Toll services" }).where(eq(requirements.requirement_id, top.requirement_id)).run();
    db.update(requirements).set({ source_label: "2.2.1" }).where(eq(requirements.requirement_id, title.requirement_id)).run();
    joinRows(db, { rfp_id, requirement_ids: [top.requirement_id, title.requirement_id], actor_id: "nikki.parker" });
    expect(get(db, top.requirement_id)).toMatchObject({ source_label: "2.2", requirement_text: "Toll services 2.2.1 Scope of Work" });
  });

  it("joins a lower heading whose section went to an expert: the request names the kept heading, and Undo names the lower one again", () => {
    const { db, rfp_id, top, title } = headings();
    const person = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    const sent = db.insert(expert_documents).values({ rfp_id, person_id: person.person_id, heading_requirement_id: title.requirement_id, title: "Scope of Work", mode: "items", created_by: "nikki.parker" }).returning().get();
    const headingOf = () => db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, sent.expert_document_id)).get()!.heading_requirement_id;
    const r = joinRows(db, { rfp_id, requirement_ids: [top.requirement_id, title.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 headings joined into one: 2.2.1 Scope of Work. The section sent to an expert is now this heading's section." });
    expect(headingOf()).toBe(top.requirement_id);
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(headingOf()).toBe(title.requirement_id);
  });

  it("moves a sent section by position when the headings are far apart, and refuses only when no heading would hold it (D-569)", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Toll Services RFP", issuer_name: "A state toll agency", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const row = (ordinal: number, text: string, kind: string, level: number | null = null) =>
      db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", heading_level: level, mandatory_level: "mandatory", source_reference_ids: [] }).returning().get();
    const intro = row(0, "Intro", "heading", 1);
    row(1, "Describe your firm.", "question");
    const other = row(2, "Other", "heading", 1);
    row(3, "Describe your staff.", "question");
    const scope = row(4, "Scope", "heading", 1);
    row(5, "Describe your scope.", "question");
    const person = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    const sent = db.insert(expert_documents).values({ rfp_id, person_id: person.person_id, heading_requirement_id: scope.requirement_id, title: "Scope", mode: "items", created_by: "nikki.parker" }).returning().get();
    const headingOf = () => db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, sent.expert_document_id)).get()!.heading_requirement_id;
    const r = joinRows(db, { rfp_id, requirement_ids: [intro.requirement_id, scope.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 headings joined into one: Intro Scope. The section sent to an expert is now the section of the heading above it." });
    expect(headingOf()).toBe(other.requirement_id);
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(headingOf()).toBe(scope.requirement_id);

  });

  it("refuses only a sent first heading whose kept row is not a heading while other rows stay under it (D-569)", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Toll Services RFP", issuer_name: "A state toll agency", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const row = (ordinal: number, text: string, kind: string, level: number | null = null) =>
      db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", heading_level: level, mandatory_level: "mandatory", source_reference_ids: [] }).returning().get();
    const scope = row(0, "Scope", "heading", 1);
    const q1 = row(1, "Describe your scope.", "question");
    row(2, "Include a plan.", "question");
    const person = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    db.insert(expert_documents).values({ rfp_id, person_id: person.person_id, heading_requirement_id: scope.requirement_id, title: "Scope", mode: "items", created_by: "nikki.parker" }).run();
    db.insert(response_items).values({ rfp_id, requirement_id: q1.requirement_id, response_text: "Draft.", edited_by: "joana" }).run();
    expect(joinRows(db, { rfp_id, requirement_ids: [scope.requirement_id, q1.requirement_id], actor_id: "nikki.parker" }).message).toBe(
      "The section under #1 was sent to an expert, and no heading would hold it after the join. Join it into a heading instead.",
    );
  });

  it("joins a heading whose section went to an expert into a question with a draft: the request names the heading above, and Undo names it again (D-569)", () => {
    const { db, rfp_id, top, title, q } = headings();
    db.insert(response_items).values({ rfp_id, requirement_id: q.requirement_id, response_text: "We use a two-stage notice.", edited_by: "joana" }).run();
    const person = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    const sent = db.insert(expert_documents).values({ rfp_id, person_id: person.person_id, heading_requirement_id: title.requirement_id, title: "Scope of Work", mode: "items", created_by: "nikki.parker" }).returning().get();
    const headingOf = () => db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, sent.expert_document_id)).get()!.heading_requirement_id;
    const r = joinRows(db, { rfp_id, requirement_ids: [title.requirement_id, q.requirement_id], actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 rows joined into a. The section sent to an expert is now the section of the heading above it.", requirement_id: q.requirement_id });
    expect(headingOf()).toBe(top.requirement_id);
    expect(get(db, q.requirement_id).parent_requirement_id).toBeNull();
    expect(unjoinRows(db, nikki, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(headingOf()).toBe(title.requirement_id);
    expect(get(db, q.requirement_id).parent_requirement_id).toBe(title.requirement_id);
  });
});
