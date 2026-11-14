import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, package_items, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { joinRows } from "./edit";
import { inDocumentOrder } from "./outline";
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

  it("refuses a gap, a heading, a row with work on it, and a single row, changing nothing", () => {
    const { db, rfp_id, heading, a, b, c, d } = setup();
    db.insert(response_items).values({ rfp_id, requirement_id: d.requirement_id, response_text: "None in five years.", edited_by: "joana" }).run();
    const join = (ids: string[]) => joinRows(db, { rfp_id, requirement_ids: ids, actor_id: "nikki.parker" }).message;
    expect(join([a.requirement_id, c.requirement_id])).toBe("Only rows next to each other in the list join. Choose a run with no gaps.");
    expect(join([heading.requirement_id, a.requirement_id])).toBe("Headings are not joined. Unpick the heading, or edit its words instead.");
    expect(join([c.requirement_id, d.requirement_id])).toBe("7.2 cannot be joined in. It has a draft answer that depends on it.");
    expect(join([b.requirement_id])).toBe("Pick two or more rows to join.");
    expect(db.select().from(workflow_events).all()).toHaveLength(0);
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

  it("joins a row whose file is not known with the rows around it, and names the two files when they differ (D-391)", () => {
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
    expect(join([b.requirement_id, x.requirement_id]).message).toBe("These rows come from RFP.pdf and Exhibit A.pdf. Choose rows from one file.");
    expect(join([a.requirement_id, lost.requirement_id, b.requirement_id]).ok).toBe(true);
    expect(texts(db, rfp_id)).toEqual(["State of Minnesota\nSWIFT Event # 2000018796\nDirect Care & Treatment", "Exhibit A"]);
  });
});
