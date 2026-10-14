import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { expertReplyId } from "@/lib/retrieve/expert-replies";
import { loadEvidence, type EvidenceRef } from "./load";
import { evidenceRfp, loadEvidenceFor } from "./practice";

const OWNER = "dani.smathers";
const OTHER = "nikki.parker";

/** One practice RFP of Dani's with a row behind every kind of reference that reads an RFP. */
function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Practice", issuer_name: "City of Fairview (practice)" }).returning().get();
  db.insert(S.practice_rfps).values({ rfp_id: rfp.rfp_id, actor_id: OWNER, created_at: "2026-10-10T00:00:00Z" }).run();
  const pi = db
    .insert(S.package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "Practice.pdf", normalized_display_name: "Practice", captured_by: OWNER, storage_reference: "x" })
    .returning()
    .get();
  db.insert(S.document_chunks).values({ package_item_id: pi.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text: "Practice text", char_count: 13 }).run();
  const sr = db.insert(S.source_references).values({ source_object_type: "package_item", source_object_id: pi.package_item_id, locator_type: "page", locator_value: "page 1", captured_by: OWNER }).returning().get();
  const item = db.insert(S.content_items).values({ title: "Encryption", content_type: "atomic_answer", content_text_or_reference: "Shared body", content_hash: "h1", origin: "responsive_export" }).returning().get();
  const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "q", normalized_requirement: "q", category: "c", source_label: "1" }).returning().get();
  const run = db
    .insert(S.ai_runs)
    .values({ correlation_id: "c", rfp_id: rfp.rfp_id, task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "p", schema_version: "1", status: "ok" })
    .returning()
    .get();
  const ri = db
    .insert(S.response_items)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "t", claims: [{ claim_text: "a", source_ids: [item.content_item_id], support_class: "direct_source" }] })
    .returning()
    .get();
  const sme = db
    .insert(S.sme_questions)
    .values({ rfp_id: rfp.rfp_id, domain: "security", subject: "Keys", body: "How often?", status: "answered", answered_at: "2026-10-10T00:00:00Z", answer_text: "Yearly." })
    .returning()
    .get();
  db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: rfp.rfp_id, event_type: "rfp.created", actor_type: "user", actor_id: OWNER }).run();
  const event = db.select().from(S.workflow_events).where(eq(S.workflow_events.rfp_id, rfp.rfp_id)).get()!;
  const refs: Record<string, EvidenceRef> = {
    chunk: { kind: "chunk", id: pi.package_item_id, context: "page 1" },
    page: { kind: "page", id: pi.package_item_id, context: "1" },
    ref: { kind: "ref", id: sr.source_reference_id },
    run: { kind: "run", id: run.ai_run_id },
    event: { kind: "event", id: String(event.sequence) },
    event_id: { kind: "event", id: event.event_id },
    reply: { kind: "item", id: expertReplyId(sme.sme_question_id) },
  };
  return { db, rfp, item, ri, refs };
}

/** What the same kind of reference opens to when it names no row. */
const nothing = (db: ReturnType<typeof seed>["db"], ref: EvidenceRef) => loadEvidence(db, { kind: ref.kind, id: ref.id.startsWith("sme_reply_") ? "sme_reply_none" : "none" });

describe("evidence on a practice RFP (D-132)", () => {
  it("finds the RFP each kind of reference reads", () => {
    const { db, rfp, item, ri, refs } = seed();
    for (const ref of Object.values(refs)) expect(evidenceRfp(db, ref)).toBe(rfp.rfp_id);
    expect(evidenceRfp(db, { kind: "item", id: item.content_item_id, context: ri.response_item_id })).toBe(rfp.rfp_id);
    expect(evidenceRfp(db, { kind: "item", id: item.content_item_id })).toBeNull();
    expect(evidenceRfp(db, { kind: "fact", id: "f1" })).toBeNull();
  });

  it("opens everything for the person working it", () => {
    const { db, refs } = seed();
    for (const ref of Object.values(refs)) expect(loadEvidenceFor(db, ref, OWNER)).toEqual(loadEvidence(db, ref));
  });

  it("reads to anyone else exactly as a reference that names nothing", () => {
    const { db, refs } = seed();
    for (const [name, ref] of Object.entries(refs)) {
      const ev = loadEvidenceFor(db, ref, OTHER);
      expect(ev.kind, name).toBe("missing");
      expect(ev, name).toEqual(nothing(db, ref));
      expect(JSON.stringify(ev)).not.toMatch(/Practice|Yearly/);
    }
  });

  it("still opens a shared library item to anyone else, without the practice answer around it", () => {
    const { db, item, ri } = seed();
    const ev = loadEvidenceFor(db, { kind: "item", id: item.content_item_id, context: ri.response_item_id }, OTHER);
    expect(ev).toEqual(loadEvidence(db, { kind: "item", id: item.content_item_id }));
    expect(ev.kind === "item" && ev.item.body).toBe("Shared body");
  });

  it("hides a retired practice RFP from its owner too", () => {
    const { db, rfp, refs } = seed();
    db.update(S.practice_rfps).set({ retired_at: "2026-10-10T01:00:00Z" }).where(eq(S.practice_rfps.rfp_id, rfp.rfp_id)).run();
    expect(loadEvidenceFor(db, refs.chunk, OWNER).kind).toBe("missing");
  });

  it("leaves evidence on ordinary RFPs alone", () => {
    const { db } = seed();
    const real = db.insert(S.rfp_opportunities).values({ rfp_name: "Real", issuer_name: "County" }).returning().get();
    const run = db
      .insert(S.ai_runs)
      .values({ correlation_id: "c2", rfp_id: real.rfp_id, task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "p", schema_version: "1", status: "ok" })
      .returning()
      .get();
    expect(loadEvidenceFor(db, { kind: "run", id: run.ai_run_id }, OTHER).kind).toBe("run");
  });
});
