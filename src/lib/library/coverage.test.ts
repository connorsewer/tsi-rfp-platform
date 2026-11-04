import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { content_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { requirementsView } from "@/lib/extract/requirements-view";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { libraryGaps } from "@/lib/insights/gaps";
import { coverageLevel, coverageSentence, coverageSummary, latestCoverage, readCoverage } from "./coverage";

const ENTRIES = [
  ["Do you encrypt consumer data at rest?", "Consumer data is encrypted at rest with AES-256.", "approved_trusted"],
  ["What payment options do consumers have?", "Consumers pay by card, ACH or check.", "imported_unreviewed"],
  ["Describe your call center hours", "Our call centers are open 8 to 8 Eastern.", "approved_trusted"],
] as const;

function seed(): { db: Db; rfp_id: string; q: Record<string, string> } {
  const db = openDb(":memory:");
  for (const [title, body, trust] of ENTRIES) {
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", trust_status: trust, line_of_business_tags: ["ARM"] }).run();
  }
  reindexAll(db);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI collections", issuer_name: "SGI", line_of_business: "ARM" }).returning().get();
  const q: Record<string, string> = {};
  [
    ["enc", "How do you encrypt consumer data at rest?"],
    ["pay", "What payment options do consumers have?"],
    ["hours", "What are your call center hours and holidays?"],
    ["drone", "Describe your drone fleet."],
  ].forEach(([k, text], i) => {
    q[k] = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", source_label: `Q${i + 1}` }).returning().get().requirement_id;
  });
  return { db, rfp_id: rfp.rfp_id, q };
}

/** Jev as a lookup: how well each entry's words answer the question. */
const judge = (score: (question: string, answer: string) => number): Pick<AiGateway, "judge"> => ({
  judge: async (state) => {
    const s = state as { requirement: string; candidates: Array<{ candidate: string; answer: string }> };
    return {
      adapter: "typesafe",
      calibrated: true,
      ai_run_id: "r",
      usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 0 },
      answers: s.candidates.map((c) => ({ kind: "score" as const, id: c.candidate, score: score(s.requirement, c.answer) })),
    };
  },
});

describe("library coverage", () => {
  it("levels a question by the best answer the fact checker found and whether anyone approved it", () => {
    expect(coverageLevel([])).toBe("none");
    expect(coverageLevel([{ trust_status: "approved_trusted", score: 5 }])).toBe("approved");
    expect(coverageLevel([{ trust_status: "imported_unreviewed", score: 4 }, { trust_status: "approved_trusted", score: 2 }])).toBe("unreviewed_only");
    expect(coverageLevel([{ trust_status: "approved_trusted", score: 3 }])).toBe("partial");
    expect(coverageLevel([{ trust_status: "approved_trusted", score: 2 }])).toBe("none");
    expect(coverageLevel([{ trust_status: "approved_trusted", score: null }])).toBeNull();
  });

  it("reads every question, records one event, and feeds the package line and the gaps list", async () => {
    const { db, rfp_id, q } = seed();
    const read = await readCoverage(
      db,
      judge((q, a) => (q.includes("encrypt") && a.includes("AES") ? 5 : q.includes("payment") && a.includes("card") ? 4 : q.includes("hours") && a.includes("8 to 8") ? 3 : 1)),
      rfp_id,
      "c",
    );
    expect(read.counts).toEqual({ approved: 1, unreviewed_only: 1, partial: 1, none: 1 });
    const latest = latestCoverage(db, rfp_id)!;
    expect(Object.fromEntries(latest.rows.map((r) => [r.requirement_id, r.level]))).toEqual({ [q.enc]: "approved", [q.pay]: "unreviewed_only", [q.hours]: "partial", [q.drone]: "none" });
    expect(latest.rows.find((r) => r.requirement_id === q.enc)?.best?.title).toBe("Do you encrypt consumer data at rest?");
    expect(coverageSentence(latest)).toBe("1 of 4 questions have an approved answer in the library; 1 only unreviewed ones; 1 partly; 1 nothing.");
    expect(coverageSummary(db, rfp_id)).toContain("Library coverage");
    const gaps = libraryGaps(db).flatMap((g) => g.questions);
    expect(gaps.map((g) => [g.label, g.why])).toEqual([["Q4", "not_in_library"]]);
  });

  it("counts only the questions on the list now, and says which ones the read never saw (D-375)", async () => {
    const { db, rfp_id, q } = seed();
    await readCoverage(db, judge(() => 1), rfp_id, "c");
    // Read again deletes the rows it replaces and adds new ones; a person removes another.
    db.delete(requirements).where(eq(requirements.requirement_id, q.enc)).run();
    db.update(requirements).set({ status: REMOVED_STATUS }).where(eq(requirements.requirement_id, q.pay)).run();
    for (const text of ["Describe your security program.", "List your certifications."])
      db.insert(requirements).values({ rfp_id, ordinal: 9, requirement_text: text, normalized_requirement: text, category: "general", kind: "question" }).run();
    const latest = latestCoverage(db, rfp_id)!;
    expect(latest.rows.map((r) => r.requirement_id).sort()).toEqual([q.hours, q.drone].sort());
    expect(latest.unchecked).toBe(2);
    expect(coverageSentence(latest)).toBe("0 of 4 questions have an approved answer in the library; 2 nothing; 2 not checked yet.");
    expect(requirementsView(db, rfp_id).coverage).toMatchObject({ counts: { approved: 0, unreviewed_only: 0, partial: 0, none: 2 }, unchecked: 2 });
  });

  it("does not read the library against a question a person removed", async () => {
    const { db, rfp_id, q } = seed();
    db.update(requirements).set({ status: REMOVED_STATUS }).where(eq(requirements.requirement_id, q.drone)).run();
    const read = await readCoverage(db, judge(() => 1), rfp_id, "c");
    expect(read.rows.map((r) => r.requirement_id)).not.toContain(q.drone);
    expect(read.rows).toHaveLength(3);
  });

  it("stops when the fact checker can't read, and records nothing", async () => {
    const { db, rfp_id } = seed();
    await expect(readCoverage(db, { judge: async () => Promise.reject(new Error("down")) }, rfp_id, "c")).rejects.toThrow(/could not read/);
    expect(latestCoverage(db, rfp_id)).toBeNull();
  });
});
