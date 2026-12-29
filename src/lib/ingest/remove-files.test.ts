import { and, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { reverserOf } from "@/lib/actions/reversers";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent, type WorkflowEventRow } from "@/lib/domain/events";
import { onPackage, removedFile } from "@/lib/domain/package-files";
import { document_chunks, document_passages, jobs, requirement_reads, package_items, requirement_gates, requirements, response_items, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { hasReadFiles } from "@/lib/extract/run";
import { listStates } from "@/lib/extract/list-confirm";
import { droppedRows, takeOffList } from "@/lib/extract/not-in-new-version";
import { sourcePages } from "@/lib/extract/source-pages";
import { filesToRead, readBefore, requirementFilesOf } from "@/lib/extract/sources";
import { packagePage } from "./package-page";
import { removeFiles, removeFilesPreview } from "./remove-files";
import { undoFilesBatch } from "./remove-files-undo";
import { replacedIds, setReplaces } from "./replaces";
import { addendumAdditions } from "./addendum-requirements";
import { openAddendumAnswers } from "@/lib/rfp/addendum-answers";

const writer = (correlation_id: string): Principal => ({ actor_id: "a.b", correlation_id, via: "button" }) as Principal;

/**
 * Undo for adding files. An RFP whose questions came from its RFP document gets Add files:
 * an addendum and a new copy of the price form. Undo takes both off: rows only the addendum gave come off unless a person
 * worked on them, the old price form is read again, a job naming the addendum stops, and Undo puts all of it back.
 */
function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Water District Collections", issuer_name: "Water District", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = (name: string, correlation_id: string, values: Partial<typeof package_items.$inferInsert> = {}) => {
    const id = db
      .insert(package_items)
      .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "a.b", storage_reference: `unused/${name}`, document_type: "questionnaire", version_status: "current", requirements_source: true, text_extracted_at: "2026-11-01T00:00:00.000Z", ...values })
      .returning()
      .get().package_item_id;
    recordEvent(db, { rfp_id, event_type: "package_item.captured", actor_type: "user", actor_id: "a.b", correlation_id, related_object_type: "package_item", related_object_id: id, metadata: { original_filename: name } });
    db.insert(document_chunks).values({ package_item_id: id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: `Text of ${name}`, char_count: 10 }).run();
    return id;
  };
  const rfpDoc = file("RFP.docx", "load-0");
  const priceV1 = file("Price form.xlsx", "load-0", { document_type: "pricing_form", requirements_source: false });
  const addendum = file("Addendum 1.pdf", "add-1", { document_type: "addendum" });
  const priceV2 = file("Price form v2.xlsx", "add-1", { document_type: "pricing_form", requirements_source: false });
  expect(setReplaces(db, { rfp_id, package_item_id: priceV2, replaces: priceV1, by: { actor_id: "a.b", actor_type: "user", correlation_id: "add-1" } }, { by_person: false }).ok).toBe(true);

  let ordinal = 0;
  const row = (label: string, from: string) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: from, locator_type: "page", locator_value: "1", captured_by: "a.b" }).returning().get().source_reference_id;
    return db
      .insert(requirements)
      .values({ rfp_id, ordinal: ordinal++, requirement_text: `Question ${label}`, normalized_requirement: `question ${label}`, category: "general", kind: "question", mandatory_level: "mandatory", source_label: label, source_reference_ids: [ref] })
      .returning()
      .get().requirement_id;
  };
  const fromRfp = row("1.1", rfpDoc);
  const untouched = row("A-1", addendum);
  const signetDraft = row("A-2", addendum);
  db.insert(response_items).values({ rfp_id, requirement_id: signetDraft, response_text: "Signet's draft.", status: "drafted" }).run();
  const personDraft = row("A-3", addendum);
  db.insert(response_items).values({ rfp_id, requirement_id: personDraft, response_text: "A writer's answer.", status: "drafted", edited_by: "writer.two" }).run();
  const gated = row("A-4", addendum);
  db.insert(requirement_gates).values({ rfp_id, requirement_id: gated, gate_category: "insurance", system_classification: "unresolved", system_rationale: "Marked by a person.", confidence: 0 }).run();
  const asked = row("A-5", addendum);
  db.insert(sme_questions).values({ rfp_id, requirement_id: asked, domain: "security", subject: "SOC 2", body: "Do we hold SOC 2?", status: "awaiting_response" }).run();
  return { db, rfp_id, rfpDoc, priceV1, addendum, priceV2, fromRfp, untouched, signetDraft, personDraft, gated, asked };
}

const status = (db: Db, id: string) => db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, id)).get()!.s;
const onFiles = (db: Db, rfp_id: string) => db.select({ id: package_items.package_item_id }).from(package_items).where(onPackage(rfp_id)).all().map((f) => f.id);

describe("Undo for adding files", () => {
  it("takes every file of the act off, with the rows only they gave; rows with work on them stay and are named", () => {
    const s = setup();
    const { db, rfp_id } = s;
    const r = removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/^Removed 2 files and 2 questions that came only from them\. Signet reads the earlier copy again\./);
    expect(r.message).toContain("A-3 (a person worked on its answer), A-4 (it has a gate), A-5 (it has an expert question) stay on the list. To take them off, use Remove from the list on Files and checks.");
    // The act the words name takes all three off.
    expect(droppedRows(db, rfp_id).map((d) => d.id).sort()).toEqual([s.personDraft, s.gated, s.asked].sort());
    expect(onFiles(db, rfp_id).sort()).toEqual([s.rfpDoc, s.priceV1].sort());
    for (const id of [s.untouched, s.signetDraft]) expect(status(db, id)).toBe(REMOVED_STATUS);
    for (const id of [s.fromRfp, s.personDraft, s.gated, s.asked]) expect(status(db, id)).not.toBe(REMOVED_STATUS);
    // The files and the rows stay in the record; a person's answer stays where it is, and Signet's draft is set aside, as Remove sets it aside.
    expect(db.select().from(package_items).all()).toHaveLength(4);
    expect(db.select().from(response_items).where(eq(response_items.requirement_id, s.personDraft)).all()).toHaveLength(1);
    expect(removedFile(db, s.addendum)).toBe(true);
    expect(takeOffList(db, writer("take-off"), { rfp_id, requirement_ids: [s.personDraft, s.gated, s.asked] }).ok).toBe(true);
    for (const id of [s.personDraft, s.gated, s.asked]) expect(status(db, id)).toBe(REMOVED_STATUS);
  });

  it("is honored by the main readers: Files, what is read, Replaces, chunks, addendum offers", () => {
    const s = setup();
    const { db, rfp_id } = s;
    // The addendum's stored reads offer a question and an answer until it is removed.
    recordEvent(db, { rfp_id, event_type: "package_item.addendum_requirements_read", actor_type: "system", actor_id: "ingest.readAddendumRequirements", correlation_id: "r", related_object_type: "package_item", related_object_id: s.addendum, metadata: { proposals: [{ key: "new question", source_label: "A-9", requirement_text: "New question", kind: "question", mandatory_level: "mandatory" }] } });
    recordEvent(db, { rfp_id, event_type: "package_item.addendum_answers_read", actor_type: "system", actor_id: "ingest.readAddendumRequirements", correlation_id: "r", related_object_type: "package_item", related_object_id: s.addendum, metadata: { answers: [{ key: "k1", package_item_id: s.addendum, file: "Addendum 1.pdf", locator: null, question: "When is it due?", answer: "December 2.", quote: "", buyer_question_id: null, requirement_id: null, label: null }] } });
    db.update(package_items).set({ requirements_source: null }).where(eq(package_items.package_item_id, s.addendum)).run();
    expect(addendumAdditions(db, rfp_id, s.addendum)).toHaveLength(1);
    expect(openAddendumAnswers(db, rfp_id)).toHaveLength(1);

    removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    expect(packagePage(db, rfp_id)!.items.map((i) => i.package_item_id).sort()).toEqual([s.rfpDoc, s.priceV1].sort());
    const rows = db.select().from(package_items).where(onPackage(rfp_id)).all();
    expect(filesToRead(requirementFilesOf(rows, readBefore(db, rfp_id)))).not.toContain(s.addendum);
    expect(replacedIds(rows).has(s.priceV1)).toBe(false);
    expect(addendumAdditions(db, rfp_id, s.addendum)).toEqual([]);
    expect(openAddendumAnswers(db, rfp_id)).toEqual([]);
  });

  it("still opens a removed file by its id, for a citation or an expert's link", () => {
    const { db, rfp_id, addendum } = setup();
    db.insert(document_passages).values({ passage_id: "p-add", package_item_id: addendum, rfp_id, ordinal: 0, shape: "paragraph", text: "Addendum text.", label: null, body_start: 0, page: 1, locator: "page 1", anchor: [], style: {}, char_count: 14 }).run();
    removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    expect(sourcePages(db, rfp_id, addendum)).not.toBeNull();
  });

  it("leaves Requirements' file list, unless a question that stayed still comes from it", () => {
    const s = setup();
    const { db, rfp_id } = s;
    for (const file of [s.addendum, s.priceV2]) db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 1, accounted: 1, complete: true }).run();
    removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    const listed = listStates(db, rfp_id).map((f) => f.package_item_id);
    // A-3, A-4 and A-5 stayed and come from the addendum; nothing stayed from the new price form.
    expect(listed).toContain(s.addendum);
    expect(listed).not.toContain(s.priceV2);
  });

  it("takes off a row that cites two files of the same press", () => {
    const s = setup();
    const { db, rfp_id } = s;
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: s.priceV2, locator_type: "page", locator_value: "1", captured_by: "a.b" }).returning().get().source_reference_id;
    const both = db.select().from(requirements).where(eq(requirements.requirement_id, s.untouched)).get()!;
    db.update(requirements).set({ source_reference_ids: [...both.source_reference_ids, ref] }).where(eq(requirements.requirement_id, s.untouched)).run();
    removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    expect(status(db, s.untouched)).toBe(REMOVED_STATUS);
  });

  it("leaves a sent RFP's list as it is, and still takes the files off", () => {
    const s = setup();
    const { db, rfp_id } = s;
    db.update(rfp_opportunities).set({ lifecycle_state: "submitted" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    const r = removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    expect(r.message).toContain("The RFP is sent, so its list of questions stays as it is.");
    expect(status(db, s.untouched)).not.toBe(REMOVED_STATUS);
    expect(removedFile(db, s.addendum)).toBe(true);
  });

  it("counts no text as read when only removed files hold it", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "One file", issuer_name: "X" }).returning().get().rfp_id;
    const id = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "a.pdf", normalized_display_name: "a.pdf", captured_by: "a.b", storage_reference: "x" }).returning().get().package_item_id;
    recordEvent(db, { rfp_id, event_type: "package_item.captured", actor_type: "user", actor_id: "a.b", correlation_id: "add-9", related_object_type: "package_item", related_object_id: id, metadata: {} });
    db.insert(document_chunks).values({ package_item_id: id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "1", text: "x", char_count: 1 }).run();
    expect(hasReadFiles(db, rfp_id)).toBe(true);
    expect(removeFiles(db, writer("u"), { rfp_id, batch: "add-9" }).ok).toBe(true);
    expect(hasReadFiles(db, rfp_id)).toBe(false);
  });

  it("stops a job that names one of the files and leaves the others", () => {
    const s = setup();
    const { db, rfp_id } = s;
    const job = (file: string, st: "queued" | "running") => db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "j", status: st, payload: { package_item_id: file } }).returning().get().job_id;
    const queued = job(s.addendum, "queued");
    const running = job(s.priceV2, "running");
    const other = job(s.rfpDoc, "queued");
    removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    const st = (id: string) => db.select().from(jobs).where(eq(jobs.job_id, id)).get()!;
    expect(st(queued)).toMatchObject({ status: "cancelled" });
    expect(st(queued).finished_at).not.toBeNull();
    expect(st(running)).toMatchObject({ status: "cancelled", finished_at: null });
    expect(st(other).status).toBe("queued");
  });

  it("round trip: Undo puts the files, Replaces and the rows back, and Undo of that takes them off again", () => {
    const s = setup();
    const { db, rfp_id } = s;
    const removed = removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    const back = undoFilesBatch(db, writer("undo-undo-1"), { rfp_id, batch: removed.batch! });
    expect(back).toMatchObject({ ok: true, message: "2 files back on the RFP." });
    expect(onFiles(db, rfp_id)).toHaveLength(4);
    expect(replacedIds(db.select().from(package_items).where(onPackage(rfp_id)).all()).has(s.priceV1)).toBe(true);
    for (const id of [s.untouched, s.signetDraft]) expect(status(db, id)).not.toBe(REMOVED_STATUS);
    expect(db.select().from(response_items).where(eq(response_items.requirement_id, s.signetDraft)).all()).toHaveLength(1);

    const again = undoFilesBatch(db, writer("undo-undo-2"), { rfp_id, batch: back.batch! });
    expect(again.ok).toBe(true);
    expect(again.message).toMatch(/^Removed 2 files and 2 questions that came only from them\./);
    expect(onFiles(db, rfp_id)).toHaveLength(2);
    for (const id of [s.untouched, s.signetDraft]) expect(status(db, id)).toBe(REMOVED_STATUS);
  });

  it("Ask's Undo takes the act back by the same reversers", () => {
    const s = setup();
    const { db, rfp_id } = s;
    removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, "undo-add-1")).orderBy(desc(workflow_events.sequence)).all() as WorkflowEventRow[];
    const by = { principal: writer("ask-undo"), undoes_turn: "undo-add-1" };
    for (const e of events) if (e.event_type === "package_item.removed" || e.event_type === "requirement.removed") expect(reverserOf(e)?.(db, e, by)).toEqual({ ok: true });
    expect(onFiles(db, rfp_id)).toHaveLength(4);
  });

  it("a file stays off when another file now replaces the same earlier copy, and the others still come back", () => {
    const s = setup();
    const { db, rfp_id } = s;
    const removed = removeFiles(db, writer("undo-add-1"), { rfp_id, batch: "add-1" });
    const v3 = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Price form v3.xlsx", normalized_display_name: "Price form v3.xlsx", captured_by: "a.b", storage_reference: "x" }).returning().get().package_item_id;
    expect(setReplaces(db, { rfp_id, package_item_id: v3, replaces: s.priceV1, by: { actor_id: "a.b", actor_type: "user", correlation_id: "c" } }).ok).toBe(true);
    const back = undoFilesBatch(db, writer("undo-undo-1"), { rfp_id, batch: removed.batch! });
    expect(back.ok).toBe(true);
    expect(back.message).toMatch(/^1 file back on the RFP\. “Price form v2\.xlsx” stays as it is: “Price form v3\.xlsx” now replaces the same earlier file/);
    expect(removedFile(db, s.addendum)).toBe(false);
    expect(removedFile(db, s.priceV2)).toBe(true);
  });

  it("refuses only when there is nothing to remove", () => {
    const s = setup();
    const { db, rfp_id } = s;
    expect(removeFilesPreview(db, { rfp_id, batch: "no-such-act" })).toEqual({ ok: false, message: "These files are not on the RFP now, so there is nothing to remove." });
    expect(removeFiles(db, writer("u1"), { rfp_id, batch: "add-1" }).ok).toBe(true);
    expect(removeFiles(db, writer("u2"), { rfp_id, batch: "add-1" }).ok).toBe(false);
    expect(db.select().from(workflow_events).where(and(eq(workflow_events.correlation_id, "u2"))).all()).toEqual([]);
  });
});
