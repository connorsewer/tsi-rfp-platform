import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";
import { document_chunks, document_passages, document_reads, extracted_fields, package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { applyLigatureFix, changedWords, LIGATURES_FIXED, lookalikesBefore, planLigatureFix, planSize, unligature } from "./ligature-fix";

const SYSTEM = { actor_type: "system" as const, actor_id: "scripts.fixLigatures" };

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "RIHCA", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "nikki.parker", storage_reference: "unused/RFP.pdf" }).returning().get().package_item_id;
  return { db, rfp_id, file };
}

function passage(db: Db, rfp_id: string, file: string, i: number, text: string, label: string | null = null, body_start = 0) {
  const passage_id = `${file}-p${i}`;
  db.insert(document_passages)
    .values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "paragraph", text, label, body_start, page: 1, locator: "page 1", anchor: [], style: {}, char_count: text.replace(/\s+/g, "").length })
    .run();
  return passage_id;
}

describe("D-281 lookalike letters in stored RFP words", () => {
  it("maps exactly as the PDF reader does since D-260, only inside a word", () => {
    expect(unligature("Describe your documentaƟon experƟse and CerƟfied plaƞorms; seƩlement")).toBe("Describe your documentation expertise and Certified platforms; settlement");
    expect(unligature("Ɵ alone stays, as does ƞ")).toBe("Ɵ alone stays, as does ƞ");
    expect(unligature("NegoƟate")).toBe("Negotiate");
    expect(changedWords("credenƟals and analyƟcs, analyƟcs")).toEqual(["credenƟals", "analyƟcs"]);
    expect(lookalikesBefore("A. CerƟfied", 3)).toBe(0);
    expect(lookalikesBefore("A. CerƟfied")).toBe(1);
  });

  it("uses the reader's own pattern, so the stored words match a fresh read", () => {
    const worker = fs.readFileSync(path.join(process.cwd(), "src/lib/ingest/passages/pdf-runs-worker.mjs"), "utf8");
    const src = worker.match(/const LOOKALIKE = \/(.+)\/gu;/)![1];
    const reader = new RegExp(src, "gu");
    const sample = "documentaƟon plaƞorms seƩle Ɵ ƞ AƟB xƟ1 ƩOP";
    expect(sample.replace(reader, (c) => ({ "Ɵ": "ti", "ƞ": "tf", "Ʃ": "tt" })[c]!)).toBe(unligature(sample));
  });

  it("counts without writing, then fixes questions, passages and fields in one go, and again finds nothing", () => {
    const { db, rfp_id, file } = setup();
    const sqlite = rawClient(db);
    const p0 = passage(db, rfp_id, file, 0, "C. Data Security — Describe credenƟals and plaƞorms.", "C", 3);
    const p1 = passage(db, rfp_id, file, 1, "No lookalikes here.");
    const before = "C. Data Security — Describe credenƟals and plaƞorms.".replace(/\s+/g, "").length;
    db.insert(document_reads).values({ package_item_id: file, rfp_id, status: "read", reader: "pdfjs-layout@1", source_chars: 70, passage_chars: 70, passage_count: 2 }).run();
    const q = db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "Describe credenƟals and plaƞorms.", normalized_requirement: "describe credenƟals and plaƞorms", category: "security", kind: "question", source_reference_ids: [], passage_ids: [p0] }).returning().get().requirement_id;
    const clean = db.insert(requirements).values({ rfp_id, ordinal: 1, requirement_text: "No lookalikes here.", normalized_requirement: "no lookalikes here", category: "other", kind: "question", source_reference_ids: [], passage_ids: [p1] }).returning().get().requirement_id;
    const f = db.insert(extracted_fields).values({ rfp_id, field_name: "required_certifications", extracted_value: "CerƟfied coding credenƟals", normalized_value: null, human_value: "CerƟfied as typed", confidence: 0.6, status: "found" }).returning().get().extracted_field_id;

    const page = "Page 3: Describe credenƟals and plaƞorms.";
    const c = db.insert(document_chunks).values({ package_item_id: file, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 3", text: page, char_count: page.length }).returning().get().chunk_id;

    const plan = planLigatureFix(sqlite);
    expect(planSize(plan)).toBe(4);
    // Counting wrote nothing.
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q)).get()!.requirement_text).toContain("Ɵ");

    expect(applyLigatureFix(db, sqlite, plan, SYSTEM)).toEqual({ written: 4, skipped: 0 });
    expect(db.select().from(document_chunks).where(eq(document_chunks.chunk_id, c)).get()).toMatchObject({ text: "Page 3: Describe credentials and platforms.", char_count: page.length + 2 });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q)).get()).toMatchObject({ requirement_text: "Describe credentials and platforms.", normalized_requirement: "describe credentials and platforms" });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, clean)).get()!.requirement_text).toBe("No lookalikes here.");
    const p = db.select().from(document_passages).where(eq(document_passages.passage_id, p0)).get()!;
    // The id stays, so the question keeps its passage; the label sits before every lookalike, so body_start stays.
    expect(p).toMatchObject({ text: "C. Data Security — Describe credentials and platforms.", body_start: 3, char_count: before + 2 });
    expect(db.select().from(document_reads).get()).toMatchObject({ source_chars: 72, passage_chars: 72 });
    // A person's value is theirs.
    expect(db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, f)).get()).toMatchObject({ extracted_value: "Certified coding credentials", human_value: "CerƟfied as typed" });
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, LIGATURES_FIXED)).all();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ rfp_id, actor_type: "system", related_object_id: rfp_id });
    expect(events[0].metadata).toMatchObject({ requirements: 1, passages: 1, chunks: 1, fields: 1 });

    expect(planSize(planLigatureFix(sqlite))).toBe(0);
  });

  it("moves body_start past a lookalike in the label, and leaves a row a person changed since the count", () => {
    const { db, rfp_id, file } = setup();
    const sqlite = rawClient(db);
    const p0 = passage(db, rfp_id, file, 0, "SecƟon 4 Describe it.", "SecƟon 4", 9);
    const q = db.insert(requirements).values({ rfp_id, ordinal: 0, requirement_text: "Describe experƟse.", normalized_requirement: "describe experƟse", category: "other", kind: "question", source_reference_ids: [], passage_ids: [p0] }).returning().get().requirement_id;
    const plan = planLigatureFix(sqlite);
    db.update(requirements).set({ requirement_text: "Describe your team's expertise." }).where(eq(requirements.requirement_id, q)).run();

    expect(applyLigatureFix(db, sqlite, plan, SYSTEM)).toEqual({ written: 1, skipped: 1 });
    expect(db.select().from(document_passages).where(eq(document_passages.passage_id, p0)).get()).toMatchObject({ text: "Section 4 Describe it.", body_start: 10 });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, q)).get()!.requirement_text).toBe("Describe your team's expertise.");
  });
});
