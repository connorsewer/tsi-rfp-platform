import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { judge, judgePromptHash } from "@/lib/ai-gateway/judge";
import { cleanupFlags } from "./cleanup";
import { readStaleness } from "./stale-read";
import { outOfDateRead, stalenessOf, staleQuestion, staleText } from "./staleness";

const SEPT = new Date("2026-09-24T12:00:00Z");

describe("the one out-of-date question (audit A-05)", () => {
  it("carries this month's date, and the line moves with the year", () => {
    const q = staleQuestion(SEPT);
    expect(q.question).toBe("As of September 2026, is this library text current or likely stale?");
    expect(q.kind === "choice" && q.descriptions?.likely_stale).toContain("dated before 2025");
    expect(staleQuestion(new Date("2027-02-01T00:00:00Z")).question).toContain("February 2027");
  });

  it("reads the entry's current text only, with the tagging pass's read as the fallback", () => {
    const mark = { content_hash: "h1", at: "2026-09-20T00:00:00Z", month: "September 2026", probability: 0.97, calibrated: true, ai_run_id: "r" };
    expect(stalenessOf({ metadata: { stale_read: mark }, content_hash: "h1" })?.stale).toBe(true);
    // Edited since the read: the read is an older text's (L-15).
    expect(stalenessOf({ metadata: { stale_read: mark }, content_hash: "h2" })).toBeNull();
    // Before D-060 only the tagging pass read it.
    const legacy = { enrichment: { content_hash: "h1", at: "2026-09-01T00:00:00Z", out_of_date: true, out_of_date_probability: 0.81 } };
    expect(stalenessOf({ metadata: legacy, content_hash: "h1" })).toMatchObject({ stale: true, probability: 0.81 });
    expect(stalenessOf({ metadata: legacy, content_hash: "h2" })).toBeNull();
    // A newer read replaces it, whatever it says.
    expect(stalenessOf({ metadata: { ...legacy, stale_read: { ...mark, probability: 0.2 } }, content_hash: "h1" })?.stale).toBe(false);
  });

  it("is settled by a review after it, and an edit clears the cleanup flag", () => {
    const metadata = { stale_read: { content_hash: "h1", at: "2026-09-20T00:00:00Z", month: "September 2026", probability: 0.97, calibrated: true, ai_run_id: null } };
    expect(outOfDateRead({ metadata, content_hash: "h1", last_reviewed_at: "2026-09-10T00:00:00Z" })).not.toBeNull();
    expect(outOfDateRead({ metadata, content_hash: "h1", last_reviewed_at: "2026-09-21T00:00:00Z" })).toBeNull();
    expect(cleanupFlags({ metadata, content_hash: "h1", last_reviewed_at: null })).toContain("out_of_date");
    expect(cleanupFlags({ metadata, content_hash: "h2", last_reviewed_at: null })).not.toContain("out_of_date");
  });
});

describe("readStaleness", () => {
  function seed() {
    const db = openDb(":memory:");
    const item = db
      .insert(S.content_items)
      .values({ title: "Headcount", content_type: "atomic_answer", content_text_or_reference: "TSI employs 3,100 people as of 2021.", content_hash: "h1", origin: "responsive_export" })
      .returning()
      .get();
    return { db, item };
  }

  it("keeps the read on the entry when it read the entry's current text", async () => {
    const { db, item } = seed();
    const asked: JudgeQuestion[][] = [];
    const gateway: Pick<AiGateway, "judge"> = {
      judge: async (_s, questions) => (
        asked.push(questions),
        { adapter: "typesafe", calibrated: true, ai_run_id: "run-1", usage: { input_tokens: 1, output_tokens: 1, cost_usd: null, latency_ms: 1 }, answers: [{ kind: "choice", id: "stale", choice: "likely_stale", probabilities: { likely_stale: 0.99, current: 0.01 } }] }
      ),
    };
    const text = staleText(item.title, item.content_text_or_reference);
    const { reads } = await readStaleness(db, gateway, [{ source_id: item.content_item_id, text }, { source_id: "other", text: "Not in the library." }], { rfp_id: null, correlation_id: "c" }, SEPT);
    expect(reads.map((r) => r.probability)).toEqual([0.99, 0.99]);
    const row = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, item.content_item_id)).get()!;
    expect(row.metadata).toMatchObject({ stale_read: { content_hash: "h1", month: "September 2026", probability: 0.99, ai_run_id: "run-1" } });
    expect(asked[0][0].question).toContain("September 2026");
  });

  it("does not keep a read of a slice that isn't the entry's text", async () => {
    const { db, item } = seed();
    const gateway: Pick<AiGateway, "judge"> = {
      judge: async () => ({ adapter: "typesafe", calibrated: true, ai_run_id: "r", usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 0 }, answers: [{ kind: "choice", id: "stale", choice: "current", probabilities: { current: 0.9, likely_stale: 0.1 } }] }),
    };
    await readStaleness(db, gateway, [{ source_id: item.content_item_id, text: "An older copy." }], { rfp_id: null, correlation_id: "c" }, SEPT);
    const row = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, item.content_item_id)).get()!;
    expect((row.metadata as Record<string, unknown>).stale_read).toBeUndefined();
  });
});

describe("judge cache (audit A-07)", () => {
  it("answers from a stored TypeSafe read of the same state and questions, without a call", async () => {
    const db = openDb(":memory:");
    const state = { text: "Headcount\nTSI employs 4,900 people." };
    const questions = [staleQuestion(SEPT)];
    db.insert(S.ai_runs)
      .values({
        ai_run_id: "stored",
        correlation_id: "c",
        task_id: "JUDGE",
        task_version: "1.0.0",
        kind: "judge",
        provider: "openai",
        model_id: "jev",
        judge_adapter: "typesafe",
        prompt_hash: judgePromptHash(state, questions),
        schema_version: "1",
        status: "ok",
        output: { answers: [{ kind: "choice", id: "stale", choice: "current", probabilities: { current: 0.9, likely_stale: 0.1 } }] },
      })
      .run();
    const r = await judge(state, questions, { rfp_id: null, correlation_id: "c", cache: true, adapter: "typesafe" }, db);
    expect(r).toMatchObject({ cached: true, ai_run_id: "stored", calibrated: true });
    expect(db.select().from(S.ai_runs).all()).toHaveLength(1);
  });
});
