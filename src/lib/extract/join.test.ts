import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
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
    db.insert(response_items).values({ rfp_id, requirement_id: d.requirement_id, response_text: "None in five years." }).run();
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
});
