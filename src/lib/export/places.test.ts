import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { exhibit_ties, required_artifacts, requirements, response_items, rfp_exhibits, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { EXHIBIT_PLACE_REVERSERS, exhibitPlaces, setExhibitPlace, uploadedExhibits } from "@/lib/exhibits/exhibit-place";
import { confirmDestinations, destinations, leavesWord, setDestination, undoConfirm } from "@/lib/extract/destinations";
import { exportPlaces } from "./places";
import { proposalBody } from "./proposal/build";
import { answersWorkingCopy, portalAnswers } from "./word";

const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.walsh", role: "writer", via: "button", correlation_id: "c-1" };

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Places", issuer_name: "Issuer", lifecycle_state: "package_ready" }).returning().get();
  const rfp_id = rfp.rfp_id;
  let n = 0;
  const row = (kind: "question" | "heading", extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal: n++, category: "operations", kind, heading_level: kind === "heading" ? 1 : null, mandatory_level: "mandatory", requirement_text: `Row ${n} words.`, normalized_requirement: `Row ${n}`, source_label: `${n}`, ...extra })
      .returning()
      .get();
  const h = row("heading");
  const narrative = row("question");
  const portal = row("question", { response_type: "portal_text", character_limit: 40 });
  const cell = row("question", { answer_slot: { sheet: "Pricing", cell: "C4" } });
  const upload = row("question", { response_type: "file_upload" });
  const answer = (r: { requirement_id: string }, text: string, status: "approved" | "drafted" = "approved") =>
    db.insert(response_items).values({ rfp_id, requirement_id: r.requirement_id, response_text: text, status }).returning().get();
  for (const r of [narrative, portal, cell]) answer(r, `Answer for ${r.source_label}.`);
  const exhibit = (name: string) => db.insert(required_artifacts).values({ rfp_id, name, kind: "document", timing: "with_bid" }).returning().get();
  return { db, rfp_id, h, narrative, portal, cell, upload, exhibit, answer };
}

const questionsOf = (db: ReturnType<typeof openDb>, rfp_id: string) => proposalBody(db, rfp_id, "approved").filter((b) => b.kind === "question").map((b) => (b.kind === "question" ? b.label : null));

describe("the Word documents leave out what a person sent elsewhere (D-250)", () => {
  it("keeps a bare suggestion in, and leaves out a place a person set, on the row or its heading", () => {
    const { db, rfp_id, h, narrative, portal, cell } = setup();
    // The portal and cell rows are only suggestions: still in.
    expect(questionsOf(db, rfp_id)).toEqual([narrative.source_label, portal.source_label, cell.source_label, "5"]);
    expect(leavesWord(destinations(db, rfp_id).get(portal.requirement_id))).toBe(false);
    setDestination(db, NEIL, { rfp_id, requirement_id: portal.requirement_id, destination: "portal" });
    expect(questionsOf(db, rfp_id)).toEqual([narrative.source_label, cell.source_label, "5"]);
    // A heading set to the spreadsheet takes its questions with it; one set back to Word on its own stays.
    setDestination(db, NEIL, { rfp_id, requirement_id: h.requirement_id, destination: "spreadsheet" });
    setDestination(db, NEIL, { rfp_id, requirement_id: narrative.requirement_id, destination: "word" });
    // The File upload question takes a file whatever its heading says, and stays in, as before.
    expect(questionsOf(db, rfp_id)).toEqual([narrative.source_label, "5"]);
    expect(exportPlaces(db, rfp_id).leftOut).toBe(2);
  });
});

describe("exhibits we upload (D-250)", () => {
  it("suggests an upload for an exhibit tied to a file upload or a portal question, and a person's place wins", () => {
    const { db, rfp_id, upload, portal, exhibit } = setup();
    const plain = exhibit("Org chart");
    const tied = exhibit("Insurance certificate");
    const viaPortal = exhibit("W-9");
    const file = (name: string, requirement_id: string, artifact_id: string) => {
      const e = db.insert(rfp_exhibits).values({ rfp_id, version_id: `v-${name}`, added_by: "t" }).returning().get();
      db.insert(exhibit_ties).values({ exhibit_id: e.exhibit_id, requirement_id, rfp_id, tied_by: "t" }).run();
      db.update(required_artifacts).set({ exhibit_id: e.exhibit_id }).where(eq(required_artifacts.required_artifact_id, artifact_id)).run();
    };
    file("coi", upload.requirement_id, tied.required_artifact_id);
    file("w9", portal.requirement_id, viaPortal.required_artifact_id);
    const places = exhibitPlaces(db, rfp_id);
    expect(places.get(plain.required_artifact_id)).toMatchObject({ value: "appendix", from: "suggested" });
    expect(places.get(tied.required_artifact_id)).toMatchObject({ value: "upload", from: "suggested", reason: "It is tied to 5, which takes a file." });
    expect(places.get(viaPortal.required_artifact_id)).toMatchObject({ value: "upload", reason: "It is tied to 3, which goes in the buyer's portal." });
    expect([...uploadedExhibits(db, rfp_id)].sort()).toEqual([tied.required_artifact_id, viaPortal.required_artifact_id].sort());

    expect(setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: tied.required_artifact_id, goes_in: "appendix" })).toMatchObject({ ok: true, message: "Insurance certificate goes in as an appendix of our Word response." });
    expect(setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: plain.required_artifact_id, goes_in: "upload" }).ok).toBe(true);
    const after = exhibitPlaces(db, rfp_id);
    expect(after.get(tied.required_artifact_id)).toMatchObject({ value: "appendix", from: "own" });
    expect(after.get(plain.required_artifact_id)).toMatchObject({ value: "upload", from: "own" });
    expect(exportPlaces(db, rfp_id).uploads.map((u) => u.name).sort()).toEqual(["Org chart", "W-9"]);
    expect(setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: plain.required_artifact_id, goes_in: "upload" }).ok).toBe(false);
  });

  it("refuses a form, and Ask's Undo puts the place back while nobody changed it since", () => {
    const { db, rfp_id, exhibit } = setup();
    const form = db.insert(required_artifacts).values({ rfp_id, name: "Signed addenda", kind: "form", timing: "with_bid" }).returning().get();
    expect(setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: form.required_artifact_id, goes_in: "upload" }).ok).toBe(false);
    const a = exhibit("Org chart");
    setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: a.required_artifact_id, goes_in: "upload" });
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "exhibit.place_set")).get()!;
    const by = { principal: { ...NEIL, correlation_id: "c-undo" }, turn_id: "t" } as never;
    expect(EXHIBIT_PLACE_REVERSERS["exhibit.place_set"](db, e, by)).toEqual({ ok: true });
    expect(db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).get()!.goes_in).toBeNull();
    // Set again, then changed by hand: the first event no longer holds.
    setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: a.required_artifact_id, goes_in: "upload" });
    const again = db.select().from(workflow_events).where(eq(workflow_events.event_type, "exhibit.place_set")).all().at(-1)!;
    setExhibitPlace(db, NEIL, { rfp_id, required_artifact_id: a.required_artifact_id, goes_in: "appendix" });
    expect(EXHIBIT_PLACE_REVERSERS["exhibit.place_set"](db, again, by)).toMatchObject({ ok: false });
  });
});

describe("Confirm all's Undo in one press (D-250)", () => {
  it("hands back every row the confirm stored, except one placed since", () => {
    const { db, rfp_id, portal, cell } = setup();
    const r = confirmDestinations(db, NEIL, { rfp_id });
    expect(r.ok).toBe(true);
    const placed = r.placed!;
    expect(placed.length).toBeGreaterThan(1);
    setDestination(db, NEIL, { rfp_id, requirement_id: cell.requirement_id, destination: "word" });
    const u = undoConfirm(db, NEIL, { rfp_id, requirement_ids: placed });
    expect(u).toMatchObject({ ok: true, message: "Back to the suggestions, except 1 place changed since." });
    const now = destinations(db, rfp_id);
    expect(now.get(portal.requirement_id)?.from).toBe("suggested");
    expect(now.get(cell.requirement_id)).toMatchObject({ value: "word", from: "own" });
    // Twice does nothing more.
    expect(undoConfirm(db, NEIL, { rfp_id, requirement_ids: placed }).ok).toBe(false);
  });
});

describe("the files by place (D-250)", () => {
  it("writes the Portal answers document with each answer's length, and the working copy names the sheet and cell", async () => {
    const { db, rfp_id, portal, cell } = setup();
    const places = exportPlaces(db, rfp_id);
    expect(places.portal).toEqual([portal.requirement_id]);
    const doc = await portalAnswers(db, rfp_id, places.portal);
    expect(doc).toMatchObject({ count: 1, approved: 1 });
    expect(doc.file_name).toMatch(/portal answers/);
    await expect(portalAnswers(db, rfp_id, [])).rejects.toThrow("No answers go in the buyer's portal.");

    setDestination(db, NEIL, { rfp_id, requirement_id: cell.requirement_id, destination: "spreadsheet_via_word" });
    expect(exportPlaces(db, rfp_id).viaWord).toEqual([cell.requirement_id]);
    const copy = await answersWorkingCopy(db, rfp_id, { requirement_ids: [cell.requirement_id] });
    const xml = await docXml(copy.buffer);
    expect(xml).toContain("Goes in the buyer&apos;s spreadsheet, sheet Pricing, cell C4");
  });
});

async function docXml(buffer: Buffer): Promise<string> {
  const JSZip = (await import("jszip")).default;
  return (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
}
