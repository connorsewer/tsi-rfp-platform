import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, content_items } from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { getPrices, getTiers } from "@/lib/ai-gateway/settings";
import { askLibrary, composeAnswer, estimatedAskCostUsd } from "./ask";

const ENTRIES = [
  ["Do you encrypt consumer data at rest?", "Consumer data is encrypted at rest with AES-256 in every data center."],
  ["How is data in transit protected?", "Data in transit uses TLS 1.2 or higher."],
  ["What is your company address?", "500 Virginia Drive, Fort Washington, PA."],
  ["Describe your data retention policy", "Consumer data is kept seven years, then destroyed."],
] as const;

function seed(): { db: Db; ids: string[] } {
  const db = openDb(":memory:");
  const ids = ENTRIES.map(
    ([title, body]) =>
      db
        .insert(content_items)
        .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", trust_status: "approved_trusted" })
        .returning()
        .get().content_item_id,
  );
  reindexAll(db);
  return { db, ids };
}

describe("Search and ask (audit A-01)", () => {
  it("ranks the matches by Jev's read and says how well each answers", async () => {
    const { db } = seed();
    const asked: JudgeQuestion[][] = [];
    const judge: Pick<AiGateway, "judge"> = {
      judge: async (state, questions) => {
        asked.push(questions);
        const candidates = (state as { candidates: Array<{ candidate: string; answer: string }> }).candidates;
        return {
          adapter: "typesafe",
          calibrated: true,
          ai_run_id: "r",
          usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 0 },
          answers: candidates.map((c) => ({ kind: "score" as const, id: c.candidate, score: c.answer.includes("at rest") ? 5 : 2 })),
        };
      },
    };
    const r = await askLibrary(db, judge, "How do you protect consumer data at rest?", "c");
    expect(r.ranked_by).toBe("jev");
    expect(r.hits[0]).toMatchObject({ title: "Do you encrypt consumer data at rest?", score: 5, relevance: "answers it directly and completely" });
    expect(r.hits.length).toBeLessThanOrEqual(5);
    // A-09: the judge reads the text, not the trust status or use count.
    expect(JSON.stringify(asked)).not.toContain("approved_trusted");
  });

  it("keeps the word order when Jev can't read", async () => {
    const { db } = seed();
    const r = await askLibrary(db, { judge: async () => Promise.reject(new Error("down")) }, "consumer data at rest", "c");
    expect(r.ranked_by).toBe("words");
    expect(r.hits.length).toBeGreaterThan(0);
  });

  it("writes a suggested answer from the entries shown only", async () => {
    const { db, ids } = seed();
    let sources: string[] = [];
    const charged: Array<{ spend_owner?: string; via?: string | null }> = [];
    const gateway = {
      generate: async (_task: unknown, input: { retrieved_sources: Array<{ source_object_id: string }> }, opts: { spend_owner?: string; via?: string | null }) => {
        sources = input.retrieved_sources.map((s) => s.source_object_id);
        charged.push({ spend_owner: opts.spend_owner, via: opts.via });
        return {
          ai_run_id: "g",
          usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.04, latency_ms: 1 },
          output: { status: "ok", failure: null, result: { response_text: `Data at rest is encrypted with AES-256. [${ids[0]}]`, claims: [], confidence_profile: {}, unsupported_inferences: [], required_domain_reviews: [], open_questions: ["Key rotation"] } },
        };
      },
    } as unknown as Pick<AiGateway, "generate">;
    const r = await composeAnswer(db, gateway, "How do you protect consumer data at rest?", [ids[0], ids[3]], "c");
    expect(sources).toEqual([ids[0], ids[3]]);
    expect(r).toMatchObject({ cost_usd: 0.04, sources: [{ content_item_id: ids[0], rank: 1 }, { content_item_id: ids[3], rank: 2 }], open_questions: ["Key rotation"] });
    expect(await composeAnswer(db, gateway, "Anything?", [], "c")).toHaveProperty("refused");
    // G-03: the run is charged to whoever asked, when the action names them.
    await composeAnswer(db, gateway, "Do you encrypt data?", [ids[0]], "c2", "pat.viewer");
    expect(charged).toEqual([{ spend_owner: undefined, via: undefined }, { spend_owner: "pat.viewer", via: "button" }]);
  });
});

describe("the cost shown before a suggested answer", () => {
  const run = (db: Db, cost: number, rfp_id: string | null) =>
    db
      .insert(ai_runs)
      .values({ correlation_id: "c", task_id: "AI-TASK-009", task_version: "1.0.0", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok", cost_usd: cost, rfp_id })
      .run();

  it("reads earlier library asks, not RFP drafting, which reads far more", async () => {
    const { db, ids } = seed();
    run(db, 0.1, "an-rfp");
    // No library ask yet: the token math on the four short entries, at the reasoning tier's price, not the RFP's $0.10.
    const price = (await getPrices(db))[(await getTiers(db)).reasoning.model_id];
    const chars = "Do you encrypt data?".length + ENTRIES.reduce((n, [t, b]) => n + t.length + 1 + b.length, 0);
    expect(await estimatedAskCostUsd(db, "Do you encrypt data?", ids)).toBeCloseTo(((chars / 4 + 1_000) * price.input_per_million_usd + 800 * price.output_per_million_usd) / 1_000_000, 8);
    run(db, 0.008, null);
    run(db, 0.01, null);
    expect(await estimatedAskCostUsd(db, "Do you encrypt data?", ids)).toBeCloseTo(0.009, 6);
  });
});
