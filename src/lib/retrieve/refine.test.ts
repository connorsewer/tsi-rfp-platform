import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import type { JudgeAnswer, JudgeResult } from "@/lib/ai-gateway/contracts";
import { ensureFts, reindexAll } from "./fts";
import { contentHash } from "./import";
import { candidatePairs, jaccard, keepSeparate, numbersDiffer, qualityFlags, refineLibrary, shingles, type RefineDeps, type RefineState } from "./refine";
import { workflow_events } from "@/lib/domain/schema";
import { searchContent } from "./search";
import { retrieveForRequirement } from "./retrieve";

const SOC = "TSI completes an annual SOC 2 Type II examination performed by an independent CPA firm, covering security, availability and confidentiality. The most recent report covers the twelve months ending March 31, 2026 and is available under NDA.";
const SOC_COPY = `${SOC} `;
// Reworded: about 0.5 similar, so Jev decides.
const SOC_REWORDED =
  "TSI completes a SOC 2 Type II examination every year, performed by an independent CPA firm and covering security, availability and confidentiality. The latest report covers the twelve months ending March 31, 2026 and can be shared under NDA.";

function seed(db: Db) {
  const add = (title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
    db
      .insert(content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", line_of_business_tags: ["ARM"], domain_tags: ["information_security"], ...extra })
      .returning()
      .get();
  const items = {
    soc: add("Do you have a SOC 2 report?", SOC, { usage_count: 12 }),
    socCopy: add("Provide your most recent SOC 2 Type II report", SOC_COPY, { usage_count: 80, line_of_business_tags: ["TSI_CANADA"] }),
    socApproved: add("SOC 2 audit", SOC_REWORDED, { usage_count: 3, trust_status: "approved_trusted" }),
    staff1: add("How many employees does TSI have?", "TSI employs approximately 3,200 people across 20 offices in the United States and Canada.", { usage_count: 40, domain_tags: ["company_information"] }),
    staff2: add("How many employees does TSI have", "TSI has about 1,900 employees working from 14 offices.", { usage_count: 5, domain_tags: ["company_information"] }),
    pointer: add("Provide your certificate of insurance", "Please see attached.", { domain_tags: ["attachments_and_certifications"] }),
    empty: add("Describe your disaster recovery testing", "", { domain_tags: ["information_security"] }),
    templ: add("Account manager", "[Client Name] will be served by a dedicated account manager who reports weekly.", { domain_tags: ["service_and_solution"] }),
  };
  ensureFts(db);
  reindexAll(db);
  return items;
}

function fakeJudge(p: { interchangeable: number; contradicts: number }): RefineDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    judge: async (_state, questions): Promise<JudgeResult> => {
      calls.push(questions[0].id);
      return {
        adapter: "typesafe",
        calibrated: true,
        ai_run_id: `j${calls.length}`,
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
        answers: questions.map((q): JudgeAnswer => ({ kind: "noul", id: q.id, probability: q.id === "interchangeable" ? p.interchangeable : p.contradicts })),
      };
    },
  };
}

const refineOf = (db: Db, id: string) =>
  (db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.metadata as { refine?: RefineState }).refine;
const row = (db: Db, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;

describe("similarity helpers", () => {
  it("scores copies high and different answers low, and finds candidate pairs", () => {
    expect(jaccard(shingles(SOC), shingles(SOC_COPY))).toBe(1);
    const reworded = jaccard(shingles(SOC), shingles(SOC_REWORDED));
    expect(reworded).toBeGreaterThan(0.2);
    expect(reworded).toBeLessThan(0.85);
    const sets = new Map([
      ["a", shingles(SOC)],
      ["b", shingles(SOC_COPY)],
      ["c", shingles("Completely unrelated text about pricing tiers and invoices for each client portfolio.")],
    ]);
    expect(candidatePairs(sets)).toEqual([["a", "b"]]);
  });

  it("flags empty, pointer-only and placeholder answers", () => {
    expect(qualityFlags("  ")).toEqual(["empty"]);
    expect(qualityFlags("Please see attached.")).toEqual(["pointer_only"]);
    expect(qualityFlags("N/A")).toEqual(["pointer_only"]);
    expect(qualityFlags("[Client Name] gets a dedicated team.")).toEqual(["placeholder"]);
    expect(qualityFlags("Yes. TSI encrypts data at rest with AES-256.")).toEqual([]);
    // D-055: the import's own markers are not placeholders; an attachment's file name alone is not an answer.
    expect(qualityFlags("[ClientName] receives the org chart below.\n[image 2]")).toEqual([]);
    expect(qualityFlags("TSI COI 2025.pdf;")).toEqual(["pointer_only"]);
    expect(qualityFlags("TSI_2025_W-9 (FT. WASHINGTON ADDRESS).pdf;")).toEqual(["pointer_only"]);
  });
});

describe("refineLibrary", () => {
  it("folds copies on the words alone and keeps the approved or most-used answer as canonical", async () => {
    const db = openDb(":memory:");
    const it = seed(db);
    const r = await refineLibrary(db, null);
    expect(r.folded).toBe(1);
    // The copy used 80 times is canonical over the one used 12 times.
    expect(refineOf(db, it.soc.content_item_id)?.duplicate_of).toBe(it.socCopy.content_item_id);
    const canon = refineOf(db, it.socCopy.content_item_id)!;
    expect(canon.variants).toEqual([it.soc.content_item_id]);
    expect(canon.variant_questions).toEqual(["Do you have a SOC 2 report?"]);
    // It takes on the duplicate's line of business, and remembers it added it.
    expect(row(db, it.socCopy.content_item_id).line_of_business_tags).toEqual(["TSI_CANADA", "ARM"]);
    expect(canon.tags_added).toEqual({ lob: ["ARM"], domains: [] });
    // The reworded approved answer is in the Jev band, undecided without a judge.
    expect(r.undecided).toBeGreaterThan(0);
    expect(r.quality).toEqual({ empty: 1, pointer_only: 1, placeholder: 1 });
    expect(refineOf(db, it.pointer.content_item_id)?.quality).toEqual(["pointer_only"]);
  });

  it("asks Jev about borderline pairs and conflicts, caches the verdicts, and never touches trust", async () => {
    const db = openDb(":memory:");
    const it = seed(db);
    const deps = fakeJudge({ interchangeable: 0.93, contradicts: 0.88 });
    const r = await refineLibrary(db, deps);
    expect(deps.calls).toContain("interchangeable");
    expect(deps.calls).toContain("contradicts");
    // All three SOC answers are one cluster, and the approved one is canonical.
    expect(refineOf(db, it.socCopy.content_item_id)?.duplicate_of).toBe(it.socApproved.content_item_id);
    expect(refineOf(db, it.soc.content_item_id)?.duplicate_of).toBe(it.socApproved.content_item_id);
    expect(refineOf(db, it.socApproved.content_item_id)?.variants?.sort()).toEqual([it.soc.content_item_id, it.socCopy.content_item_id].sort());
    expect(r.folded_by_jev).toBeGreaterThan(0);
    // The two headcount answers disagree.
    expect(refineOf(db, it.staff1.content_item_id)?.conflicts_with).toEqual([{ id: it.staff2.content_item_id, probability: 0.88 }]);
    expect(r.conflicts).toBe(1);
    expect(row(db, it.soc.content_item_id).trust_status).toBe("imported_unreviewed");
    expect(row(db, it.socApproved.content_item_id).trust_status).toBe("approved_trusted");

    // A rerun reuses the cached verdicts.
    const again = fakeJudge({ interchangeable: 0.1, contradicts: 0.1 });
    const r2 = await refineLibrary(db, again);
    expect(again.calls).toEqual([]);
    expect(r2.folded).toBe(r.folded);
    expect(r2.conflicts).toBe(1);
  });

  it("respects keep-separate, stops at the Jev cap, and takes back tags when a fold ends", async () => {
    const db = openDb(":memory:");
    const it = seed(db);
    await refineLibrary(db, null);
    expect(row(db, it.socCopy.content_item_id).line_of_business_tags).toContain("ARM");
    // A person says the two copies are different answers.
    const meta = row(db, it.soc.content_item_id).metadata as Record<string, unknown>;
    db.update(content_items).set({ metadata: { ...meta, refine_keep_separate: [it.socCopy.content_item_id] } }).where(eq(content_items.content_item_id, it.soc.content_item_id)).run();
    const r = await refineLibrary(db, fakeJudge({ interchangeable: 0.1, contradicts: 0.1 }), { maxJudgeCalls: 1, concurrency: 1 });
    expect(r.judge_calls).toBe(1);
    expect(r.stopped).toBe("judge_cap");
    expect(refineOf(db, it.soc.content_item_id)?.duplicate_of).toBeUndefined();
    expect(row(db, it.socCopy.content_item_id).line_of_business_tags).toEqual(["TSI_CANADA"]);
  });

  it("puts folded questions in the index, so the old wording finds the canonical answer", async () => {
    const db = openDb(":memory:");
    const it = seed(db);
    await refineLibrary(db, null);
    const hits = searchContent(db, { query: "Do you have a SOC 2 report", usableOnly: true, limit: 5 });
    expect(hits.map((h) => h.content_item_id)).toContain(it.socCopy.content_item_id);
    expect(hits.map((h) => h.content_item_id)).not.toContain(it.soc.content_item_id);
  });

  it("folds a short answer only when the questions match too", async () => {
    const db = openDb(":memory:");
    const add = (title: string, body: string) =>
      db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export" }).returning().get();
    const discounts = add("Are there any early payment discounts or incentives for prepayment?", "No.");
    const credit = add("Do you credit report all individuals on the file?", "No");
    const credit2 = add("Do you credit report all individuals on the file", "No.");
    const r = await refineLibrary(db, null);
    expect(r.folded).toBe(1);
    expect(refineOf(db, discounts.content_item_id)?.duplicate_of).toBeUndefined();
    expect([credit.content_item_id, credit2.content_item_id]).toContain(refineOf(db, credit2.content_item_id)?.duplicate_of ?? refineOf(db, credit.content_item_id)?.duplicate_of);
  });
});

describe("drafting's view of the library (D-027)", () => {
  it("leaves out rejected, replaced, expired, folded and pointer-only items; the library search keeps them", async () => {
    const db = openDb(":memory:");
    const it = seed(db);
    await refineLibrary(db, null);
    db.update(content_items).set({ trust_status: "stale" }).where(eq(content_items.content_item_id, it.staff2.content_item_id)).run();
    // Reference only: "readable for background, never pasted into an answer".
    db.update(content_items).set({ trust_status: "reference_only" }).where(eq(content_items.content_item_id, it.socApproved.content_item_id)).run();
    const usable = searchContent(db, { query: "employees offices certificate insurance SOC report audit", usableOnly: true, limit: 20 }).map((h) => h.content_item_id);
    const all = searchContent(db, { query: "employees offices certificate insurance SOC report audit", limit: 20 }).map((h) => h.content_item_id);
    for (const id of [it.staff2.content_item_id, it.pointer.content_item_id, it.soc.content_item_id, it.socApproved.content_item_id]) {
      expect(usable).not.toContain(id);
      expect(all).toContain(id);
    }
    expect(usable).toContain(it.staff1.content_item_id);

    const { snapshot } = await retrieveForRequirement(db, undefined, { rfp_id: "r1", requirement_id: "q1", requirement_text: "How many employees and offices?" });
    expect(snapshot.source_set.map((s) => s.content_item_id)).not.toContain(it.staff2.content_item_id);
  });

  it("ranks a person's approval above an equal match", () => {
    const db = openDb(":memory:");
    const add = (title: string, trust: string) =>
      db
        .insert(content_items)
        .values({ title, content_type: "atomic_answer", content_text_or_reference: "TSI encrypts data at rest with AES-256.", content_hash: contentHash(title, trust), origin: "responsive_export", trust_status: trust as "approved_trusted" })
        .returning()
        .get();
    const plain = add("Encryption at rest", "imported_unreviewed");
    const vetted = add("Encryption at rest", "approved_trusted");
    ensureFts(db);
    reindexAll(db);
    const hits = searchContent(db, { query: "encryption at rest", limit: 5 });
    expect(hits[0].content_item_id).toBe(vetted.content_item_id);
    expect(hits[1].content_item_id).toBe(plain.content_item_id);
  });

  it("ranks an answer the team used three or more times since July 2025 above an equal match (D-039)", () => {
    const db = openDb(":memory:");
    const add = (title: string, metadata: Record<string, unknown>) =>
      db
        .insert(content_items)
        .values({ title, content_type: "atomic_answer", content_text_or_reference: "TSI encrypts data at rest with AES-256.", content_hash: contentHash(title, JSON.stringify(metadata)), origin: "responsive_export", metadata })
        .returning()
        .get();
    const plain = add("Encryption at rest", {});
    const heavy = add("Encryption at rest", { heavy_use: { since: "2025-07-01", min_uses: 3 } });
    ensureFts(db);
    reindexAll(db);
    const hits = searchContent(db, { query: "encryption at rest", limit: 5 });
    expect(hits.map((h) => h.content_item_id)).toEqual([heavy.content_item_id, plain.content_item_id]);
  });
});

describe("folds never hide a newer answer (D-047)", () => {
  const add = (db: Db, title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
    db
      .insert(content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...extra })
      .returning()
      .get();
  const OFFICES = (n: number, staff: string) =>
    `TSI operates a network of ${n} wholly owned locations, including fourteen offices in the United States, with more than ${staff} employees, and is licensed to do business in all fifty states where licensing is required.`;

  it("reads differing figures as a conflict, not a duplicate", async () => {
    expect(numbersDiffer("20 offices and 10,000 staff", "20 offices and 10000 staff")).toBe(false);
    expect(numbersDiffer("20 offices", "22 offices")).toBe(true);
    expect(numbersDiffer("twenty offices", "22 offices")).toBe(false);
    const db = openDb(":memory:");
    const older = add(db, "List your locations", OFFICES(18, "8,000"), { usage_count: 90 });
    const newer = add(db, "List your locations.", OFFICES(20, "10,000"), { usage_count: 3 });
    ensureFts(db);
    reindexAll(db);
    const judge = fakeJudge({ interchangeable: 0.99, contradicts: 0.9 });
    const r = await refineLibrary(db, judge);
    expect(r.folded).toBe(0);
    expect(judge.calls).toEqual(["contradicts"]);
    expect(refineOf(db, older.content_item_id)?.conflicts_with?.[0].id).toBe(newer.content_item_id);
  });

  it("keeps the newer text when the same answer folds, and a person can unfold it", async () => {
    const db = openDb(":memory:");
    const text = OFFICES(20, "10,000");
    const older = add(db, "List your locations", text, { usage_count: 90, metadata: { responsive_updated: "2025-03-01" } });
    const newer = add(db, "Where are your offices?", `${text} `, { usage_count: 3, metadata: { responsive_updated: "2026-08-01" } });
    ensureFts(db);
    reindexAll(db);
    await refineLibrary(db, null);
    expect(refineOf(db, older.content_item_id)?.duplicate_of).toBe(newer.content_item_id);

    const r = await keepSeparate(db, { content_item_id: older.content_item_id, actor_id: "nikki.parker" });
    expect(r).toEqual({ ok: true, separated: 1 });
    expect(refineOf(db, older.content_item_id)?.duplicate_of).toBeUndefined();
    expect(refineOf(db, newer.content_item_id)?.variants).toBeUndefined();
    expect(row(db, newer.content_item_id).metadata.refine_keep_separate).toEqual([older.content_item_id]);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.edited")).get()!;
    expect(ev).toMatchObject({ actor_id: "nikki.parker", related_object_id: older.content_item_id });
    // It stays apart on the next run, and there is nothing left to unfold.
    await refineLibrary(db, null);
    expect(refineOf(db, older.content_item_id)?.duplicate_of).toBeUndefined();
    expect((await keepSeparate(db, { content_item_id: older.content_item_id, actor_id: "nikki.parker" })).ok).toBe(false);
  });
});
