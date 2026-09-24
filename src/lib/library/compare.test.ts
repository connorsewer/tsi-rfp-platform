import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { refineLibrary, type RefineDeps } from "@/lib/retrieve/refine";
import { comparePair, resolvePair, wordDiff } from "./compare";

const contradicts: RefineDeps = {
  judge: async (_s, questions): Promise<JudgeResult> => ({
    adapter: "typesafe",
    calibrated: true,
    ai_run_id: "j",
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
    answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: q.id === "interchangeable" ? 0.1 : 0.88 })),
  }),
};

async function seed(): Promise<{ db: Db; a: string; b: string }> {
  const db = openDb(":memory:");
  const add = (title: string, body: string, usage: number) =>
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", usage_count: usage, domain_tags: ["company_information"] }).returning().get().content_item_id;
  const a = add("How many employees does TSI have?", "TSI employs approximately 3,200 people across 20 offices in the United States and Canada.", 40);
  const b = add("How many employees does TSI have", "TSI has about 1,900 employees working from 14 offices.", 5);
  ensureFts(db);
  reindexAll(db);
  await refineLibrary(db, contradicts);
  return { db, a, b };
}

const row = (db: Db, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;

describe("comparing two library entries side by side (audit L-04)", () => {
  it("marks only the words the other side doesn't have", () => {
    const d = wordDiff("TSI employs 3,200 people in 20 offices.", "TSI employs 4,900 people in 20 offices.");
    expect(d.a.filter((s) => s.changed).map((s) => s.text)).toEqual(["3,200"]);
    expect(d.b.filter((s) => s.changed).map((s) => s.text)).toEqual(["4,900"]);
    expect(d.a.map((s) => s.text).join("")).toBe("TSI employs 3,200 people in 20 offices.");
    const run = wordDiff("Offices in the United States and Canada.", "Offices in Canada.");
    expect(run.a.filter((s) => s.changed).map((s) => s.text)).toEqual(["the United States and"]);
  });

  it("reads the conflict the cleanup pass found", async () => {
    const { db, a, b } = await seed();
    expect(comparePair(db, a, b)?.relation).toEqual({ kind: "conflict", probability: 0.88 });
    expect(comparePair(db, a, a)).toBeNull();
  });

  it("keeps one: the other is retired as replaced by it, and the conflict mark goes", async () => {
    const { db, a, b } = await seed();
    const r = await resolvePair(db, { a, b, act: "keep_a", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "Kept “How many employees does TSI have”; the other is marked replaced by it." });
    expect(row(db, b).trust_status).toBe("superseded");
    expect((row(db, b).metadata as { replaced_by?: { id: string } }).replaced_by?.id).toBe(a);
    expect((row(db, a).metadata as { refine?: { conflicts_with?: unknown } }).refine?.conflicts_with).toBeUndefined();
    expect((await resolvePair(db, { a, b, act: "keep_both", actor_id: "nikki.parker" })).ok).toBe(false);
  });

  it("keeps both: they stay apart and the cleanup pass stops pairing them", async () => {
    const { db, a, b } = await seed();
    expect((await resolvePair(db, { a, b, act: "keep_both", actor_id: "nikki.parker" })).ok).toBe(true);
    expect(comparePair(db, a, b)?.relation).toEqual({ kind: "kept_separate" });
    await refineLibrary(db, contradicts);
    for (const id of [a, b]) expect((row(db, id).metadata as { refine?: { conflicts_with?: unknown } }).refine?.conflicts_with).toBeUndefined();
    expect(row(db, b).trust_status).toBe("imported_unreviewed");
  });

  it("merges: the kept entry gets the merged words as a new version, and the other is replaced by it", async () => {
    const { db, a, b } = await seed();
    expect((await resolvePair(db, { a, b, act: "merge", actor_id: "nikki.parker" })).ok).toBe(false);
    const r = await resolvePair(db, { a, b, act: "merge", merged_text: "TSI has about 4,900 employees in 20 offices.", actor_id: "nikki.parker", base_version: 1 });
    expect(r.ok).toBe(true);
    expect(row(db, a)).toMatchObject({ version: 2, content_text_or_reference: "TSI has about 4,900 employees in 20 offices." });
    expect(row(db, b).trust_status).toBe("superseded");
  });
});
