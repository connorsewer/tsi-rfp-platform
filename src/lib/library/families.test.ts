import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, facts_registry } from "@/lib/domain/schema";
import type { JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import { contentHash } from "@/lib/retrieve/import";
import { groupFamilies, questionWords, type FamilyMark } from "./families";
import { checkLibraryFacts, type FactsCheckMark } from "./facts-check";

function add(db: Db, title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) {
  return db
    .insert(content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...extra })
    .returning()
    .get();
}

const meta = <T,>(db: Db, id: string, key: string) => (db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.metadata as Record<string, unknown>)[key] as T | undefined;

/** Same question when both questions mention history; anything else is different. */
function judgeByWord(word: string) {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    judge: async (state: Record<string, unknown>, questions: JudgeQuestion[]): Promise<JudgeResult> => {
      calls.push(state);
      const same = String(state.question_a).toLowerCase().includes(word) && String(state.question_b).toLowerCase().includes(word);
      return {
        adapter: "typesafe",
        calibrated: true,
        ai_run_id: `j${calls.length}`,
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
        answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: same ? 0.93 : 0.1 })),
      };
    },
  };
}

describe("answer families (D-050)", () => {
  it("groups answers to the same question around the busiest one, reads cached verdicts on a rerun, and never chains", async () => {
    const db = openDb(":memory:");
    const main = add(db, "Provide a brief history of your company.", "TSI was founded in 1960 and has grown through acquisitions into a national receivables manager.", { usage_count: 30 });
    const variant = add(db, "Company history", "Founded in 1960, TSI serves healthcare, government and commercial clients across the United States.", {
      usage_count: 2,
      metadata: { enrichment: { question: "What is the history of your company?" } },
    });
    const other = add(db, "Describe your company ownership structure.", "TSI is privately held by a private equity sponsor and its management team.", { usage_count: 9 });
    const folded = add(db, "History of the company", "TSI was founded in 1960 and has grown through acquisitions into a national receivables manager.", {
      metadata: { refine: { content_hash: "x", at: "", quality: [], duplicate_of: "someone" } },
    });

    expect(questionWords("What is the history of your company?")).toEqual(new Set(["history"]));
    const judge = judgeByWord("history");
    const r = await groupFamilies(db, judge);
    expect(r.families).toBe(1);
    expect(meta<FamilyMark>(db, main.content_item_id, "family")).toMatchObject({ main_id: main.content_item_id, size: 2 });
    expect(meta<FamilyMark>(db, variant.content_item_id, "family")).toMatchObject({ main_id: main.content_item_id, size: 2, probability: 0.93 });
    expect(meta(db, other.content_item_id, "family")).toBeUndefined();
    expect(meta(db, folded.content_item_id, "family")).toBeUndefined();

    const again = await groupFamilies(db, judgeByWord("history"));
    expect(again.judge_calls).toBe(0);
    expect(again.families).toBe(1);
  });
});

describe("library facts check (D-050)", () => {
  it("keeps a contradicted number and a certification a person must look at, and counts the rest", async () => {
    const db = openDb(":memory:");
    for (const row of demoOverlayRows()) db.insert(facts_registry).values(row).run();
    const iso = add(db, "Certifications", "TSI is ISO 27001 certified and follows PCI DSS 3.2 for card data. We have 14 trainers on staff.", { usage_count: 5 });
    const clean = add(db, "Security", "TSI holds a SOC 2 Type II report and is ISO 27001 aligned.", {});
    const r = await checkLibraryFacts(db, null);
    expect(r.checked).toBe(2);
    const flags = meta<FactsCheckMark>(db, iso.content_item_id, "facts_check")!.flags;
    expect(flags.some((f) => f.verdict === "blocked" && /ISO/.test(f.claim_text))).toBe(true);
    expect(flags.some((f) => f.verdict === "amber" && f.claim_text === "PCI DSS 3.2")).toBe(true);
    expect(meta<FactsCheckMark>(db, clean.content_item_id, "facts_check")!.flags).toEqual([]);
    const again = await checkLibraryFacts(db, null);
    expect(again.already).toBe(2);
  });
});
