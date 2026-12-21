import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { formatEvidenceRef, loadEvidence, parseEvidenceRef } from "./load";
import { EVIDENCE_SHAPE } from "./shape";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Issuer" }).returning().get();
  const pi = db
    .insert(S.package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP", captured_by: "t", storage_reference: "x" })
    .returning()
    .get();
  ["page 1", "page 2", "page 3"].forEach((loc, i) =>
    db.insert(S.document_chunks).values({ package_item_id: pi.package_item_id, rfp_id: rfp.rfp_id, ordinal: i, locator_type: "page", locator_value: loc, text: `Text of ${loc}`, char_count: 10 }).run(),
  );
  const sr = db.insert(S.source_references).values({ source_object_type: "package_item", source_object_id: pi.package_item_id, locator_type: "page", locator_value: "page 2", evidence_text: "quoted", captured_by: "t" }).returning().get();
  const item = db.insert(S.content_items).values({ title: "RBAC", content_type: "atomic_answer", content_text_or_reference: "Body", content_hash: "h1", origin: "responsive_export" }).returning().get();
  const other = db.insert(S.content_items).values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "Body 2", content_hash: "h2", origin: "responsive_export" }).returning().get();
  const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "q", normalized_requirement: "q", category: "c", source_label: "4.01" }).returning().get();
  db.insert(S.retrieval_snapshots).values({
    retrieval_snapshot_id: "snap", rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, query: "q",
    source_set: [
      { content_item_id: other.content_item_id, content_hash: "h2", rank: 1, lexical_rank: 1, score: null, title: "MFA", trust_status: "imported_unreviewed", usage_count: 1 },
      { content_item_id: item.content_item_id, content_hash: "h1", rank: 2, lexical_rank: 2, score: null, title: "RBAC", trust_status: "imported_unreviewed", usage_count: 1 },
    ],
  }).run();
  db.insert(S.facts_registry).values({ fact_id: "f1", label: "Headcount", value_text: "10,000+", source: "demo_overlay", governance: "pending_approval" }).run();
  const run = db.insert(S.ai_runs).values({ correlation_id: "c", task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "p", schema_version: "1", status: "ok" }).returning().get();
  const ri = db.insert(S.response_items).values({
    rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "t", retrieval_snapshot_id: "snap", ai_run_id: run.ai_run_id,
    claims: [{ claim_text: "a", source_ids: [other.content_item_id], support_class: "direct_source" }, { claim_text: "b", source_ids: [item.content_item_id], support_class: "direct_source" }],
    governance_flags: [{ kind: "number_check", verdict: "red", claim_text: "4,900", detail: "d", fact_id: "f1" }],
  }).returning().get();
  db.insert(S.workflow_events).values({ correlation_id: "c", event_type: "rfp.created", actor_type: "user", actor_id: "nikki.parker" }).run();
  return { db, pi, sr, item, other, ri, run };
}

describe("parseEvidenceRef", () => {
  it("reads kind, id and context, and round-trips", () => {
    expect(parseEvidenceRef("chunk:abc:Questions!B12")).toEqual({ kind: "chunk", id: "abc", context: "Questions!B12" });
    expect(parseEvidenceRef("chunk:abc:page 2:3")?.context).toBe("page 2:3");
    expect(formatEvidenceRef({ kind: "item", id: "x", context: "y" })).toBe("item:x:y");
  });
  it("rejects unknown kinds and empty ids", () => {
    expect(parseEvidenceRef("nope:x")).toBeNull();
    expect(parseEvidenceRef("item:")).toBeNull();
    expect(parseEvidenceRef(null)).toBeNull();
  });
});

describe("loadEvidence", () => {
  it("loads a chunk with its neighbours and flags the match", () => {
    const { db, pi } = seed();
    const ev = loadEvidence(db, { kind: "chunk", id: pi.package_item_id, context: "page 2" });
    expect(ev.kind).toBe("chunk");
    if (ev.kind !== "chunk") return;
    expect(ev.file_name).toBe("RFP.pdf");
    expect(ev.chunks.map((c) => c.locator_value)).toEqual(["page 1", "page 2", "page 3"]);
    expect(ev.chunks.find((c) => c.match)?.text).toBe("Text of page 2");
  });

  it("resolves a source reference to its chunk and keeps the quoted text", () => {
    const { db, sr } = seed();
    const ev = loadEvidence(db, { kind: "ref", id: sr.source_reference_id });
    expect(ev.kind === "chunk" && ev.evidence_text).toBe("quoted");
  });

  it("loads a library item in the frame of an answer: claims, rank, frozen set, facts, run", () => {
    const { db, item, ri } = seed();
    const ev = loadEvidence(db, { kind: "item", id: item.content_item_id, context: ri.response_item_id });
    if (ev.kind !== "item") throw new Error(ev.kind);
    expect(ev.answer?.cited_by_claims).toEqual([2]);
    expect(ev.answer?.rank).toBe(2);
    expect(ev.answer?.snapshot?.map((s) => s.cited)).toEqual([true, true]);
    expect(ev.answer?.facts[0].value_text).toBe("10,000+");
    expect(ev.answer?.run?.task_id).toBe("AI-TASK-009");
  });

  it("loads a fact, a run and an event", () => {
    const { db, run } = seed();
    expect(loadEvidence(db, { kind: "fact", id: "f1" }).kind).toBe("fact");
    expect(loadEvidence(db, { kind: "run", id: run.ai_run_id }).kind).toBe("run");
    expect(loadEvidence(db, { kind: "event", id: "1" }).kind).toBe("event");
  });

  it("keeps the fact shape the panel reads at this EVIDENCE_SHAPE; a renamed or removed field raises it (shape.ts)", () => {
    const { db } = seed();
    const ev = loadEvidence(db, { kind: "fact", id: "f1" });
    if (ev.kind !== "fact") throw new Error(ev.kind);
    // If this fails, the fields changed: raise EVIDENCE_SHAPE in shape.ts and the number here, then update the list.
    expect(EVIDENCE_SHAPE).toBe(7);
    expect(Object.keys(ev).sort()).toEqual(["certification", "check_after", "companies", "delete", "fact", "kind", "last_change", "never_set", "no_source", "people", "proof", "section", "sets", "source_label", "standard", "steward", "superseded_by", "supersedes"]);
    expect(Object.keys(ev.delete).sort()).toEqual(["answers", "refused", "stated"]);
  });

  it("loads a page of an RFP's file for the whole-page view, page 1 when the page isn't a number (D-196)", () => {
    const { db, pi } = seed();
    expect(loadEvidence(db, parseEvidenceRef(`page:${pi.package_item_id}:4`)!)).toEqual({ kind: "page", rfp_id: pi.rfp_id, package_item_id: pi.package_item_id, file_name: "RFP.pdf", page: 4 });
    expect(loadEvidence(db, { kind: "page", id: pi.package_item_id, context: "x" })).toMatchObject({ page: 1 });
  });

  it("says what's missing instead of throwing", () => {
    const { db } = seed();
    for (const kind of ["item", "chunk", "ref", "fact", "run", "event", "page"] as const) {
      expect(loadEvidence(db, { kind, id: "does-not-exist" }).kind).toBe("missing");
    }
  });
});

describe("quoteAt (end-to-end run)", () => {
  it("finds the chunk that says the quote when the locator names a section", async () => {
    const { quoteAt } = await import("./load");
    const chunks = [{ text: "1. Introduction\n\nThe City invites proposals." }, { text: "2. Key dates\n\nProposal submission deadline: October 30, 2026, 2:00 PM Pacific Time" }];
    expect(quoteAt(chunks, "“Proposal submission deadline: October 30, 2026, 2:00 PM Pacific Time”")).toBe(1);
    expect(quoteAt(chunks, "Nowhere in the text at all")).toBe(-1);
    expect(quoteAt(chunks, "City")).toBe(-1);
  });
});
