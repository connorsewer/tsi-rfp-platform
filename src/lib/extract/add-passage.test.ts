import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, requirement_reads, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { reverserOf } from "@/lib/actions/reversers";
import { addPassageRow } from "./add-passage";
import { inDocumentOrder } from "./outline";
import { fileReads } from "./requirements-view";

const JOANA = "joana.reyes";

/**
 * D-349, Joana's State of Minnesota: the cover page lines the read left off as headers, put on the list
 * one by one where they read, and the "not listed" note losing each one.
 */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "State of Minnesota", issuer_name: "Direct Care and Treatment", lifecycle_state: "planning" }).returning().get().rfp_id;
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: JOANA, storage_reference: "unused/RFP.pdf" }).returning().get().package_item_id;
  const texts = ["State of Minnesota", "REQUEST FOR PROPOSAL", "Rev. April 2025 Page 1 of 7", "Describe your approach.", "Describe your staffing."];
  const ids = texts.map((text, i) => {
    const passage_id = `p${i}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "paragraph", text, label: null, page: i < 3 ? 1 : 2, locator: `page ${i < 3 ? 1 : 2}`, anchor: [], style: {}, char_count: text.length }).run();
    return passage_id;
  });
  const row = (ordinal: number, text: string, passage_id: string) =>
    db.insert(requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", source_reference_ids: [], passage_ids: [passage_id] }).returning().get();
  const approach = row(0, "Describe your approach.", ids[3]);
  const staffing = row(1, "Describe your staffing.", ids[4]);
  db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 5, accounted: 5, furniture_ids: ids.slice(0, 3), complete: true }).run();
  return { db, rfp_id, file, ids, approach, staffing };
}

const order = (s: ReturnType<typeof setup>) => inDocumentOrder(s.db, s.rfp_id).map((r) => r.requirement_text);

describe("adding a passage left off the list as a row (D-349)", () => {
  it("puts a cover line before the file's first row, as a confirmed boilerplate row holding the passage, and takes it off the note", () => {
    const s = setup();
    const r = addPassageRow(s.db, { rfp_id: s.rfp_id, passage_id: "p0", actor_id: JOANA });
    expect(r).toMatchObject({ ok: true, message: "Added as a row: State of Minnesota. 2 rows below now have new # names." });
    expect(order(s)).toEqual(["State of Minnesota", "Describe your approach.", "Describe your staffing."]);
    // The file's first row moves down a place, so no number goes below #1.
    expect(inDocumentOrder(s.db, s.rfp_id).map((r) => r.ordinal)).toEqual([0, 1, 2]);
    const added = s.db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id!)).get()!;
    expect(added).toMatchObject({ kind: "boilerplate", mandatory_level: "informational", status: "confirmed", passage_ids: ["p0"] });
    expect(added.source_reference_ids).toHaveLength(1);
    const e = s.db.select().from(workflow_events).get()!;
    expect(e).toMatchObject({ event_type: "requirement.added", actor_id: JOANA, related_object_id: added.requirement_id });
    expect(e.metadata).toMatchObject({ from_flagged_passage: true, passage_id: "p0", kind: "boilerplate" });
    const read = fileReads(s.db, s.rfp_id)[0];
    expect(read.furniture.map((p) => p.passage_id)).toEqual(["p1", "p2"]);
    expect(read.more_furniture).toBe(0);
  });

  it("puts the next cover line after the one before it, in the order the file reads", () => {
    const s = setup();
    addPassageRow(s.db, { rfp_id: s.rfp_id, passage_id: "p0", actor_id: JOANA });
    addPassageRow(s.db, { rfp_id: s.rfp_id, passage_id: "p1", actor_id: JOANA });
    expect(order(s)).toEqual(["State of Minnesota", "REQUEST FOR PROPOSAL", "Describe your approach.", "Describe your staffing."]);
  });

  it("is taken back by Undo, and the passage goes back on the note", () => {
    const s = setup();
    const r = addPassageRow(s.db, { rfp_id: s.rfp_id, passage_id: "p0", actor_id: JOANA });
    const joana: Principal = { person_id: "p-joana", actor_id: JOANA, role: "writer", via: "button", correlation_id: r.batch! };
    const e = s.db.select().from(workflow_events).get() as WorkflowEventRow;
    expect(reverserOf(e)!(s.db, e, { principal: joana, undoes_turn: r.batch! })).toEqual({ ok: true });
    expect(order(s)).toEqual(["Describe your approach.", "Describe your staffing."]);
    expect(inDocumentOrder(s.db, s.rfp_id).map((r) => r.ordinal)).toEqual([0, 1]);
    expect(fileReads(s.db, s.rfp_id)[0].furniture.map((p) => p.passage_id)).toEqual(["p0", "p1", "p2"]);
  });

  it("refuses, in a sentence, a passage it cannot add, changing nothing", () => {
    const s = setup();
    const add = (passage_id: string, actor_id = JOANA) => addPassageRow(s.db, { rfp_id: s.rfp_id, passage_id, actor_id }).message;
    expect(add("p9")).toBe("That passage is gone. Read the file again, or reload the page.");
    expect(add("p3")).toBe("That passage is no longer in the note about page numbers or headers. Reload the page.");
    expect(add("p0", "")).toBe("Adding a row needs a named person.");
    addPassageRow(s.db, { rfp_id: s.rfp_id, passage_id: "p0", actor_id: JOANA });
    expect(add("p0")).toBe("A row already has that passage.");
    expect(s.db.select().from(requirements).all()).toHaveLength(3);
  });
});
