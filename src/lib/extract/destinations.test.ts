import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities, source_references, workflow_events } from "@/lib/domain/schema";
import { confirmDestinations, DESTINATION_REVERSERS, destinations, placeInSentence, readPlaces, saidCount, setDestination, setDestinations, toConfirm, undoPlacesRead, undoSetDestinations, waitingCount } from "./destinations";
import { destinationPreview, destinationRowsPreview, destinationsConfirmPreview, destinationsReadPreview } from "./requirement-previews";
import { createExtractStubGateway } from "./stub-gateway";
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
    // suggestions other than Word, and only answers (item 4 S2): c, d, e and g, not the heading h2.
    expect(waitingCount(all)).toBe(8);
    expect(toConfirm(all)).toBe(4);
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
    expect(setDestination(db, NEIL, { rfp_id, requirement_id: f.requirement_id, destination: "spreadsheet" }).message).toMatch(/takes a separate file/);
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

  it("takes a heading's section through the headings under it, to the next heading of its level", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Nested", issuer_name: "Issuer", lifecycle_state: "package_ready" }).returning().get().rfp_id;
    let n = 0;
    const row = (kind: Kind, label: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
      db
        .insert(requirements)
        .values({ rfp_id, ordinal: n++, category: "operations", kind, heading_level: kind === "heading" ? label.split(".").length : null, source_label: label, mandatory_level: "mandatory", requirement_text: `Row ${label} words.`, normalized_requirement: `Row ${label}`, ...extra })
        .returning()
        .get();
    const cell = (c: string) => ({ answer_slot: { sheet: "Q", cell: c } });
    const top = row("heading", "3");
    const sub = row("heading", "3.1");
    const q1 = row("question", "3.1.1", cell("C1"));
    const q2 = row("question", "3.1.2", cell("C2"));
    const q3 = row("question", "3.2");
    const next = row("heading", "4");
    const q4 = row("question", "4.1");
    // The questions under 3.1 count for 3 too: two of its three go to the spreadsheet.
    expect(of(db, rfp_id, top.requirement_id)).toMatchObject({ value: "spreadsheet", reason: "2 of 3 questions under it go there." });
    const writer: Principal = { person_id: "p-writer", actor_id: "dana.quill", role: "writer", via: "button", correlation_id: "c-2" };
    confirmDestinations(db, writer, { rfp_id, requirement_ids: [top.requirement_id] });
    for (const r of [top, sub, q1, q2, q3]) expect(of(db, rfp_id, r.requirement_id).from).not.toBe("suggested");
    for (const r of [next, q4]) expect(of(db, rfp_id, r.requirement_id).from).toBe("suggested");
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
    expect(v.facts.places_to_confirm).toBe(4);
    expect(v.rows.find((r) => r.id === c.requirement_id)?.goes).toMatchObject({ value: "spreadsheet", from: "suggested" });
  });
});

describe("readPlaces (D-248)", () => {
  const SAID = "Responses to Section 1 shall be entered in the County's online portal. Proposals are due by email on March 3.";
  // R1 is h1, R2 a, R3 b, R4 c, R5 h2, R6 d, R7 e, R8 f (file upload), R9 g; I1 is the instruction.
  function withInstruction() {
    const s = setup();
    const i1 = s.db.insert(requirements).values({ rfp_id: s.rfp_id, ordinal: 99, category: "operations", kind: "instruction", mandatory_level: "mandatory", requirement_text: SAID, normalized_requirement: SAID }).returning().get();
    return { ...s, i1 };
  }
  const reading = (places: Array<{ instruction: string; quote: string; rows: string[]; goes: string }>) => createExtractStubGateway({ outputs: { "AI-TASK-039": { status: "ok", failure: null, result: { places } } } });
  const PORTAL = { instruction: "I1", quote: "shall be entered in the County's online portal", rows: ["R1"], goes: "portal" };

  it("suggests what an instruction says for the heading it names and the questions under it, quoting it", async () => {
    const { db, rfp_id, h1, a, c, h2, i1 } = withInstruction();
    const gateway = reading([PORTAL]);
    const r = await readPlaces(db, gateway, rfp_id, "c-1");
    expect(r).toMatchObject({ status: "ok", placed: 1, changed: true });
    expect(gateway.calls[0].prompt.user).toContain("[I1] Responses to Section 1");
    expect(gateway.calls[0].prompt.user).toContain("[R1] heading, level 1");
    const reason = `The RFP says "shall be entered in the County's online portal".`;
    expect(of(db, rfp_id, h1.requirement_id)).toMatchObject({ value: "portal", from: "suggested", said: true, reason });
    // The answer cell loses to the RFP's own words; the next section keeps the app's own suggestion.
    expect(of(db, rfp_id, a.requirement_id)).toMatchObject({ value: "portal", said: true, reason });
    expect(of(db, rfp_id, c.requirement_id)).toMatchObject({ value: "portal", said: true });
    expect(of(db, rfp_id, h2.requirement_id)).toMatchObject({ value: "spreadsheet", said: false });
    expect(saidCount(destinations(db, rfp_id))).toBe(4);
    const row = db.select().from(requirements).where(eq(requirements.requirement_id, h1.requirement_id)).get()!;
    expect(row.place_read).toMatchObject({ value: "portal", from_requirement_id: i1.requirement_id, ai_run_id: r.ai_run_id });
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirements.places_read")).all();
    expect(ev).toHaveLength(1);
    expect(ev[0].metadata).toMatchObject({ placed: 1, dropped: 0 });
    // The same read again changes nothing, so there is nothing for Undo to put back.
    expect(await readPlaces(db, gateway, rfp_id, "c-1b")).toMatchObject({ status: "ok", changed: false });
  });

  it("keeps a quote only when it is in the instruction word for word, and only rows on the outline", async () => {
    const { db, rfp_id, h1, a } = withInstruction();
    const r = await readPlaces(
      db,
      reading([
        { ...PORTAL, quote: "must be typed into the County's portal" },
        { ...PORTAL, instruction: "I7" },
        { ...PORTAL, rows: ["R40"] },
        // Line breaks and curly quotes in the copy don't count against it.
        { instruction: "I1", quote: "shall be entered in the\nCounty\u2019s online portal", rows: ["R2"], goes: "portal" },
      ]),
      rfp_id,
      "c-1",
    );
    expect(r).toMatchObject({ status: "ok", placed: 1 });
    expect(of(db, rfp_id, h1.requirement_id).said).toBe(false);
    expect(of(db, rfp_id, a.requirement_id)).toMatchObject({ value: "portal", said: true });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirements.places_read")).get()?.metadata).toMatchObject({ dropped: 2 });
  });

  it("never moves a place a person set, or a file upload question", async () => {
    const { db, rfp_id, a, f, h2 } = withInstruction();
    setDestination(db, NEIL, { rfp_id, requirement_id: a.requirement_id, destination: "word" });
    await readPlaces(db, reading([PORTAL, { instruction: "I1", quote: "shall be entered in the County's online portal", rows: ["R5"], goes: "portal" }]), rfp_id, "c-1");
    expect(of(db, rfp_id, a.requirement_id)).toMatchObject({ value: "word", from: "own", suggested: "portal" });
    expect(of(db, rfp_id, f.requirement_id)).toMatchObject({ value: "upload", from: "file" });
    expect(of(db, rfp_id, h2.requirement_id)).toMatchObject({ value: "portal", said: true });
  });

  it("leaves a row two instructions send to different places to the app's own suggestion", async () => {
    const { db, rfp_id, c } = withInstruction();
    await readPlaces(db, reading([{ ...PORTAL, rows: ["R4"] }, { ...PORTAL, rows: ["R4"], goes: "word" }]), rfp_id, "c-1");
    expect(of(db, rfp_id, c.requirement_id)).toMatchObject({ value: "spreadsheet", said: false });
  });

  it("replaces the last read, keeps it when a read fails, and never throws", async () => {
    const { db, rfp_id, h1 } = withInstruction();
    await readPlaces(db, reading([PORTAL]), rfp_id, "c-1");
    const failed = await readPlaces(db, createExtractStubGateway({ outputs: { "AI-TASK-039": { status: "cannot_complete_safely", result: null, failure: { reason_code: "missing_source", summary: "Empty input." } } } }), rfp_id, "c-2");
    expect(failed.status).toBe("failed");
    expect(failed.message).toMatch(/^The instructions were not read/);
    expect(of(db, rfp_id, h1.requirement_id).said).toBe(true);
    await readPlaces(db, reading([]), rfp_id, "c-3");
    expect(of(db, rfp_id, h1.requirement_id).said).toBe(false);
  });

  it("Undo puts the last read's suggestions back, unless a later read replaced them", async () => {
    const { db, rfp_id, h1, h2 } = withInstruction();
    // One gateway for the three reads, so each has its own run id.
    const reads = [[PORTAL], [{ ...PORTAL, rows: ["R5"] }], []];
    let n = 0;
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-039": () => ({ status: "ok", failure: null, result: { places: reads[n++] } }) } });
    await readPlaces(db, gateway, rfp_id, "c-1");
    const second = await readPlaces(db, gateway, rfp_id, "c-2", NEIL);
    expect(of(db, rfp_id, h1.requirement_id).said).toBe(false);
    expect(of(db, rfp_id, h2.requirement_id)).toMatchObject({ value: "portal", said: true });
    const third = await readPlaces(db, gateway, rfp_id, "c-3", NEIL);
    // The second read was replaced by the third, so its Undo says so and changes nothing.
    expect(undoPlacesRead(db, NEIL, { rfp_id, ai_run_id: second.ai_run_id! })).toMatchObject({ ok: false, message: "The instructions were read again since, so those suggestions stay." });
    expect(undoPlacesRead(db, NEIL, { rfp_id, ai_run_id: third.ai_run_id! })).toMatchObject({ ok: true });
    expect(of(db, rfp_id, h2.requirement_id)).toMatchObject({ value: "portal", said: true });
    expect(undoPlacesRead(db, NEIL, { rfp_id, ai_run_id: second.ai_run_id! })).toMatchObject({ ok: true });
    expect(of(db, rfp_id, h1.requirement_id)).toMatchObject({ value: "portal", said: true });
    expect(of(db, rfp_id, h2.requirement_id).said).toBe(false);
    // A read already undone isn't undone twice.
    expect(undoPlacesRead(db, NEIL, { rfp_id, ai_run_id: "nope" }).ok).toBe(false);
  });

  it("skips the read with no instruction on the list, and the preview refuses it", async () => {
    const { db, rfp_id } = setup();
    const gateway = reading([PORTAL]);
    expect((await readPlaces(db, gateway, rfp_id, "c-1")).status).toBe("skipped");
    expect(gateway.calls).toHaveLength(0);
    expect(destinationsReadPreview(db, { rfp_id })).toMatchObject({ ok: false });
    const { db: db2, rfp_id: r2 } = withInstruction();
    expect(destinationsReadPreview(db2, { rfp_id: r2 })).toMatchObject({ says: "Read the RFP's 1 instruction for where its answers go" });
  });
});

describe("setDestinations: the picked rows' place at once (D-532)", () => {
  const as = (correlation_id: string): Principal => ({ ...NEIL, correlation_id });
  const stored = (db: ReturnType<typeof openDb>, id: string) => db.select({ d: requirements.destination, by: requirements.destination_by }).from(requirements).where(eq(requirements.requirement_id, id)).get();

  it("sets every picked heading and question, skips a file question and a row with no place, and one batch holds the events", () => {
    const { db, rfp_id, h1, a, b, c, h2, d, e, f, g } = setup();
    const note = db.insert(requirements).values({ rfp_id, ordinal: 50, category: "operations", kind: "instruction", mandatory_level: "mandatory", requirement_text: "Submit by noon.", normalized_requirement: "Submit by noon." }).returning().get();
    const ids = [h1, a, b, c, h2, d, e, f, g, note].map((r) => r.requirement_id);
    const r = setDestinations(db, as("b-1"), { rfp_id, requirement_ids: ids, destination: "spreadsheet_via_word" });
    expect(r).toMatchObject({ ok: true, set: 8, batch: "b-1" });
    expect(r.message).toBe("8 rows go in Word, then the buyer's spreadsheet. 1 takes a file, so it stays. 1 is not a heading or a question, so it has no place.");
    for (const x of [h1, a, b, c, h2, d, e, g]) expect(of(db, rfp_id, x.requirement_id)).toMatchObject({ value: "spreadsheet_via_word", from: "own" });
    expect(of(db, rfp_id, f.requirement_id).value).toBe("upload");
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.destination_set")).all();
    expect(ev).toHaveLength(8);
    expect(new Set(ev.map((x) => x.correlation_id))).toEqual(new Set(["b-1"]));
  });

  it("leaves a row that already has that place alone, and refuses when nothing would change", () => {
    const { db, rfp_id, a, b, f } = setup();
    setDestination(db, as("b-0"), { rfp_id, requirement_id: a.requirement_id, destination: "portal" });
    const r = setDestinations(db, as("b-1"), { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], destination: "portal" });
    expect(r).toMatchObject({ ok: true, set: 1, message: "1 row goes in the buyer's portal. 1 already went there." });
    expect(setDestinations(db, as("b-2"), { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id, f.requirement_id], destination: "portal" })).toMatchObject({ ok: false, message: "Nothing changed. 2 already went there. 1 takes a file, so it stays." });
    expect(setDestinations(db, as("b-3"), { rfp_id, requirement_ids: [a.requirement_id], destination: "fax" }).ok).toBe(false);
    expect(setDestinations(db, as("b-4"), { rfp_id, requirement_ids: [], destination: "word" }).ok).toBe(false);
  });

  it("with no place, hands each picked row back to its heading or the suggestion", () => {
    const { db, rfp_id, h2, d, e } = setup();
    setDestinations(db, as("b-1"), { rfp_id, requirement_ids: [h2.requirement_id, d.requirement_id, e.requirement_id], destination: "word" });
    const r = setDestinations(db, as("b-2"), { rfp_id, requirement_ids: [d.requirement_id, e.requirement_id], destination: null });
    expect(r).toMatchObject({ ok: true, set: 2, message: "2 rows go back to their heading's place, or the suggestion." });
    expect(of(db, rfp_id, d.requirement_id)).toMatchObject({ value: "word", from: "section" });
  });

  it("is taken back in one press, each row to the place and person it had, keeping a row changed since", () => {
    const { db, rfp_id, a, b, c } = setup();
    setDestination(db, { ...NEIL, actor_id: "joana.silva", correlation_id: "b-0" }, { rfp_id, requirement_id: c.requirement_id, destination: "spreadsheet" });
    setDestinations(db, as("destination_set_rows-1"), { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id, c.requirement_id], destination: "spreadsheet_via_word" });
    setDestination(db, as("b-2"), { rfp_id, requirement_id: b.requirement_id, destination: "portal" });
    // Another act's press is never this toast's to take back.
    expect(undoSetDestinations(db, as("u-0"), { rfp_id, batch: "b-0" }).ok).toBe(false);
    const u = undoSetDestinations(db, as("u-1"), { rfp_id, batch: "destination_set_rows-1" });
    expect(u).toMatchObject({ ok: true, message: "Back to where they were, except 1 place changed since." });
    expect(stored(db, a.requirement_id)).toEqual({ d: null, by: null });
    expect(stored(db, b.requirement_id)?.d).toBe("portal");
    expect(stored(db, c.requirement_id)).toEqual({ d: "spreadsheet", by: "joana.silva" });
    // Pressed twice, nothing is left to take back.
    expect(undoSetDestinations(db, as("u-2"), { rfp_id, batch: "destination_set_rows-1" }).ok).toBe(false);
  });

  it("previews for Ask with the count that changes", () => {
    const { db, rfp_id, a, b, f } = setup();
    expect(destinationRowsPreview(db, { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id, f.requirement_id], destination: "spreadsheet_via_word" })).toMatchObject({ says: "Send 2 rows to Word, then the buyer's spreadsheet" });
    expect("says" in destinationRowsPreview(db, { rfp_id, requirement_ids: [f.requirement_id], destination: "word" })).toBe(false);
    expect("says" in destinationRowsPreview(db, { rfp_id, requirement_ids: ["gone"], destination: "word" })).toBe(false);
    // A row removed since is skipped, as the act skips it.
    expect("says" in destinationRowsPreview(db, { rfp_id, requirement_ids: [f.requirement_id, "gone"], destination: "word" })).toBe(false);
    expect(destinationRowsPreview(db, { rfp_id, requirement_ids: [a.requirement_id, "gone"], destination: "portal" })).toMatchObject({ says: expect.stringContaining("Send") });
  });
});
