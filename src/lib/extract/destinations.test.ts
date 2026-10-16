import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { confirmDestinations, DESTINATION_REVERSERS, destinations, placeInSentence, setDestination, toConfirm, waitingCount } from "./destinations";
import { destinationPreview, destinationsConfirmPreview } from "./requirement-previews";
import { requirementsView } from "./requirements-view";
import { touchedRequirementIds } from "./reread";

const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.walsh", role: "writer", via: "button", correlation_id: "c-1" };

type Kind = "question" | "heading" | "instruction";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Places", issuer_name: "Issuer", lifecycle_state: "package_ready" }).returning().get();
  let n = 0;
  const row = (kind: Kind, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, category: "operations", kind, heading_level: kind === "heading" ? 1 : null, mandatory_level: "mandatory", requirement_text: `Row ${n} words.`, normalized_requirement: `Row ${n}`, ...extra })
      .returning()
      .get();
  // Section 1: two narrative questions and one with an answer cell. Section 2: two cells and a file upload.
  const h1 = row("heading");
  const a = row("question");
  const b = row("question");
  const c = row("question", { answer_slot: { sheet: "Q", cell: "C4" } });
  const h2 = row("heading");
  const d = row("question", { answer_slot: { sheet: "Q", cell: "C5" } });
  const e = row("question", { answer_slot: { sheet: "Q", cell: "C6" } });
  const f = row("question", { response_type: "file_upload" });
  const g = row("question", { response_type: "portal_text" });
  return { db, rfp_id: rfp.rfp_id, h1, a, b, c, h2, d, e, f, g };
}

const of = (db: ReturnType<typeof openDb>, rfp_id: string, id: string) => destinations(db, rfp_id).get(id)!;

describe("suggestions (D-243)", () => {
  it("suggests from the answer type and cell, and a heading takes what most of its questions do", () => {
    const { db, rfp_id, h1, a, c, h2, d, f, g } = setup();
    const all = destinations(db, rfp_id);
    expect(all.get(a.requirement_id)).toMatchObject({ value: "word", from: "suggested" });
    expect(all.get(c.requirement_id)).toMatchObject({ value: "spreadsheet", from: "suggested", reason: "It has an answer cell in the buyer's spreadsheet." });
    expect(all.get(h1.requirement_id)).toMatchObject({ value: "word", reason: "2 of 3 questions under it go there." });
    // A File upload question is left out of its heading's count, and takes a file whatever is set.
    expect(all.get(h2.requirement_id)).toMatchObject({ value: "spreadsheet" });
    expect(all.get(d.requirement_id)?.value).toBe("spreadsheet");
    expect(all.get(f.requirement_id)).toMatchObject({ value: "upload", from: "file" });
    expect(all.get(g.requirement_id)).toMatchObject({ value: "portal" });
    // Headings and questions only; the file question never waits on anyone. The page asks only about
    // suggestions other than Word: h2, c, d, e and g.
    expect(waitingCount(all)).toBe(8);
    expect(toConfirm(all)).toBe(5);
  });

  it("suggests the buyer's form for a question read from a submission form", () => {
    const { db, rfp_id } = setup();
    const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Attachment C.docx", normalized_display_name: "Attachment C", captured_by: "t", storage_reference: "x", document_type: "submission_form" }).returning().get();
    const ref = db.insert(requirements).values({ rfp_id, ordinal: 99, category: "operations", kind: "question", mandatory_level: "mandatory", requirement_text: "Sign here.", normalized_requirement: "Sign here." }).returning().get();
    // The row's file comes from its source reference when it has no passages.
    const sr = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file.package_item_id, locator_type: "page", locator_value: "1", evidence_text: "Sign here.", captured_by: "t" }).returning().get();
    db.update(requirements).set({ source_reference_ids: [sr.source_reference_id] }).where(eq(requirements.requirement_id, ref.requirement_id)).run();
    expect(of(db, rfp_id, ref.requirement_id)).toMatchObject({ value: "buyer_form", reason: "It was read from Attachment C.docx, one of the buyer's forms." });
  });
});

describe("setDestination (D-243)", () => {
  it("sets a heading for the questions under it, a question's own wins, and clearing hands it back", () => {
    const { db, rfp_id, h2, d, e, f } = setup();
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: h2.requirement_id, destination: "spreadsheet_via_word" }).ok).toBe(true);
    expect(of(db, rfp_id, d.requirement_id)).toMatchObject({ value: "spreadsheet_via_word", from: "section", heading: { id: h2.requirement_id } });
    expect(of(db, rfp_id, f.requirement_id).value).toBe("upload");
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: e.requirement_id, destination: "word" }).ok).toBe(true);
    expect(of(db, rfp_id, e.requirement_id)).toMatchObject({ value: "word", from: "own" });
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: e.requirement_id, destination: null }).ok).toBe(true);
    expect(of(db, rfp_id, e.requirement_id).from).toBe("section");
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.destination_set")).all();
    expect(ev).toHaveLength(3);
    expect(ev.find((x) => x.related_object_id === h2.requirement_id)).toMatchObject({ actor_id: "neil.walsh", new_state: "spreadsheet_via_word" });
  });

  it("says a place inside a sentence the way a person would", () => {
    expect(placeInSentence("word")).toBe("our Word response");
    expect(placeInSentence("spreadsheet")).toBe("the buyer's spreadsheet");
    expect(placeInSentence("spreadsheet_via_word")).toBe("Word, then the buyer's spreadsheet");
  });

  it("refuses a file upload question, a place off the list, and no change", () => {
    const { db, rfp_id, a, f } = setup();
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: f.requirement_id, destination: "word" }).message).toMatch(/takes a file/);
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: a.requirement_id, destination: "fax" }).ok).toBe(false);
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: a.requirement_id, destination: null }).message).toMatch(/Nothing changed/);
    expect("says" in destinationPreview(db, { rfp_id, requirement_id: a.requirement_id, destination: "portal" })).toBe(true);
    expect("says" in destinationPreview(db, { rfp_id, requirement_id: f.requirement_id, destination: "portal" })).toBe(false);
  });
});

describe("confirmDestinations (D-243)", () => {
  it("keeps every row where it was suggested, storing a heading and only the questions that differ", () => {
    const { db, rfp_id, h1, a, b, c, h2, d, g } = setup();
    const before = destinations(db, rfp_id);
    const r = confirmDestinations(db, NEIL, { rfp_id });
    expect(r).toMatchObject({ ok: true, set: 4, placed: [h1.requirement_id, c.requirement_id, h2.requirement_id, g.requirement_id] });
    const after = destinations(db, rfp_id);
    for (const [id, was] of before) expect(after.get(id)?.value).toBe(was.value);
    expect(waitingCount(after)).toBe(0);
    const stored = (id: string) => db.select({ d: requirements.destination }).from(requirements).where(eq(requirements.requirement_id, id)).get()?.d;
    expect([stored(h1.requirement_id), stored(a.requirement_id), stored(b.requirement_id), stored(c.requirement_id)]).toEqual(["word", null, null, "spreadsheet"]);
    expect([stored(h2.requirement_id), stored(d.requirement_id), stored(g.requirement_id)]).toEqual(["spreadsheet", null, "portal"]);
    expect(confirmDestinations(db, NEIL, { rfp_id }).ok).toBe(false);
    expect("says" in destinationsConfirmPreview(db, { rfp_id })).toBe(false);
  });

  it("confirms one heading's section only, and leaves a place a person set alone", () => {
    const { db, rfp_id, h1, a, c, h2 } = setup();
    setDestination(db, NEIL, { rfp_id, requirement_id: a.requirement_id, destination: "portal" });
    confirmDestinations(db, NEIL, { rfp_id, requirement_ids: [h1.requirement_id] });
    expect(of(db, rfp_id, a.requirement_id)).toMatchObject({ value: "portal", from: "own" });
    expect(of(db, rfp_id, c.requirement_id)).toMatchObject({ value: "spreadsheet", from: "own" });
    expect(of(db, rfp_id, h2.requirement_id).from).toBe("suggested");
  });

  it("is reversed by Undo while the row still has the place it was given, and keeps a placed row on Read again", () => {
    const { db, rfp_id, h2 } = setup();
    setDestination(db, NEIL, { rfp_id, requirement_id: h2.requirement_id, destination: "word" });
    expect(touchedRequirementIds(db, rfp_id).has(h2.requirement_id)).toBe(true);
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.destination_set")).get()!;
    expect(DESTINATION_REVERSERS["requirement.destination_set"](db, e, { principal: NEIL, undoes_turn: "t-1" })).toEqual({ ok: true });
    expect(of(db, rfp_id, h2.requirement_id).from).toBe("suggested");
    expect(DESTINATION_REVERSERS["requirement.destination_set"](db, e, { principal: NEIL, undoes_turn: "t-1" }).ok).toBe(false);
  });

  it("shows on the Requirements page with a count to confirm", () => {
    const { db, rfp_id, c } = setup();
    const v = requirementsView(db, rfp_id);
    expect(v.facts.places_to_confirm).toBe(5);
    expect(v.rows.find((r) => r.id === c.requirement_id)?.goes).toMatchObject({ value: "spreadsheet", from: "suggested" });
  });
});
