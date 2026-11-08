import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { recordEvent } from "@/lib/export/paths";
import { joinRows, removeRequirement } from "./edit";
import { inDocumentOrder, REMOVED_STATUS } from "./outline";
import { touchedRequirementIds } from "./reread";
import { removedRows } from "./removed-rows";
import { shownLabel } from "@/lib/activity/undid";
import { putBackRow, REQUIREMENT_REVERSERS } from "./requirement-undo";

/** D-352 (Joana, State of Minnesota): a lead-in removed by mistake, put back from the note under its file. Undo this turn is held in `ask/undo.test.ts`. */
function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "State of Minnesota", issuer_name: "Minnesota", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, text: string, kind: string, label: string | null, heading_level: number | null = null) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", heading_level, mandatory_level: "mandatory", source_label: label, source_reference_ids: [`ref-${ordinal}`] }).returning().get();
  const heading = row(0, "Attachments", "heading", null, 1);
  const leadIn = row(1, "Submit all requested documentation, including, but not limited to, the following documents:", "lead_in", null);
  const a = row(2, "Attachment A – Affidavit of Noncollusion", "instruction", "A.");
  const b = row(3, "Attachment B – Certification Regarding Lobbying", "instruction", "B.");
  return { db, rfp_id: rfp.rfp_id, heading, leadIn, a, b };
}

const texts = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((r) => r.requirement_text);
const joana: Principal = { person_id: "p-joana", actor_id: "joana.c", role: "writer", via: "button", correlation_id: "c-page" };
const roster = new Map([["joana.c", "Joana Chrzanowski"]]);

describe("putBackRow", () => {
  it("puts a removed lead-in back in its place, with its type, and lists it under its file until then", () => {
    const { db, rfp_id, leadIn } = setup();
    const before = texts(db, rfp_id);
    removeRequirement(db, { rfp_id, requirement_id: leadIn.requirement_id, actor_id: "joana.c" });
    expect(removedRows(db, rfp_id, roster)).toMatchObject([{ id: leadIn.requirement_id, label: "B1", text: leadIn.requirement_text, was: "Lead-in", by: "Joana Chrzanowski", file: null }]);

    expect(putBackRow(db, joana, { rfp_id, requirement_id: leadIn.requirement_id })).toEqual({ ok: true, message: "Put back: Submit all requested documentation, including, but not…", requirement_id: leadIn.requirement_id });
    expect(texts(db, rfp_id)).toEqual(before);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, leadIn.requirement_id)).get()).toMatchObject({ kind: "lead_in", status: leadIn.status });
    expect(removedRows(db, rfp_id, roster)).toEqual([]);
    expect(putBackRow(db, joana, { rfp_id, requirement_id: leadIn.requirement_id }).message).toBe("P1 is on the list already.");
  });

  it("refuses a row joined into another, a row whose words are on the list again, and a row from another RFP", () => {
    const { db, rfp_id, heading, leadIn, a, b } = setup();
    joinRows(db, { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], actor_id: "joana.c" });
    expect(putBackRow(db, joana, { rfp_id, requirement_id: b.requirement_id }).message).toMatch(/^Its words are in A\. now, since it was joined into it\./);
    // A joined row is taken back on the row it went into, so the note leaves it out.
    expect(removedRows(db, rfp_id, roster)).toEqual([]);

    removeRequirement(db, { rfp_id, requirement_id: leadIn.requirement_id, actor_id: "joana.c" });
    db.insert(requirements).values({ rfp_id, ordinal: 9, requirement_text: " Submit all requested documentation, including, but not limited to, the following documents: ", normalized_requirement: "x", category: "general", kind: "lead_in", mandatory_level: "mandatory" }).run();
    expect(putBackRow(db, joana, { rfp_id, requirement_id: leadIn.requirement_id })).toEqual({ ok: false, message: "A row with the same words is already on the list." });
    expect(putBackRow(db, joana, { rfp_id: "other", requirement_id: heading.requirement_id }).ok).toBe(false);
  });

  it("leaves out rows Signet took off itself, which a read again does", () => {
    const { db, rfp_id, a } = setup();
    db.update(requirements).set({ status: REMOVED_STATUS }).where(eq(requirements.requirement_id, a.requirement_id)).run();
    recordEvent(db, { rfp_id, event_type: "requirement.removed", actor_type: "system", actor_id: "signet", correlation_id: "read", related_object_type: "requirement", related_object_id: a.requirement_id, metadata: { kind: "instruction" } });
    expect(removedRows(db, rfp_id, roster)).toEqual([]);
  });

  it("is taken back by Undo: the row is removed again, and the note names who removed it first", () => {
    const { db, rfp_id, leadIn } = setup();
    removeRequirement(db, { rfp_id, requirement_id: leadIn.requirement_id, actor_id: "joana.c" });
    const listed = removedRows(db, rfp_id, roster);
    putBackRow(db, { ...joana, actor_id: "neil.brooks", correlation_id: "c-put" }, { rfp_id, requirement_id: leadIn.requirement_id });
    const added = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.added")).get()!;
    const reverse = REQUIREMENT_REVERSERS["requirement.added"]!;
    expect(shownLabel(added)).toBe("Put back on the list");
    expect(reverse(db, added as never, { principal: joana, undoes_turn: "c-put" })).toEqual({ ok: true });
    expect(removedRows(db, rfp_id, roster)).toEqual(listed);
    // The Undo cancels only the Put back: Joana's removal stands, so a read again leaves the row removed.
    expect(touchedRequirementIds(db, rfp_id).has(leadIn.requirement_id)).toBe(true);
  });

  it("can be put back again after its Put back was undone", () => {
    const { db, rfp_id, leadIn } = setup();
    removeRequirement(db, { rfp_id, requirement_id: leadIn.requirement_id, actor_id: "joana.c" });
    putBackRow(db, { ...joana, correlation_id: "c-put" }, { rfp_id, requirement_id: leadIn.requirement_id });
    const added = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.added")).get()!;
    REQUIREMENT_REVERSERS["requirement.added"]!(db, added as never, { principal: joana, undoes_turn: "c-put" });
    expect(putBackRow(db, joana, { rfp_id, requirement_id: leadIn.requirement_id }).ok).toBe(true);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, leadIn.requirement_id)).get()).toMatchObject({ kind: "lead_in" });
    expect(touchedRequirementIds(db, rfp_id).has(leadIn.requirement_id)).toBe(true);
  });
});
