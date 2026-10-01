import { afterEach, describe, expect, it } from "vitest";
import type { JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { probabilityToScore, rerankMode, rerankWithJudge } from "./rerank";
import type { SearchHit } from "./search";

const hit = (id: string, lexical_rank: number): SearchHit => ({
  content_item_id: id,
  title: id,
  content_hash: id,
  trust_status: "imported_unreviewed",
  usage_count: 0,
  origin: "responsive_export",
  line_of_business_tags: [],
  domain_tags: [],
  lexical_rank,
  score: null,
  snippet: `${id} snippet`,
});

const result = (answers: JudgeResult["answers"]): JudgeResult => ({
  adapter: "typesafe",
  calibrated: true,
  answers,
  usage: { input_tokens: 0, output_tokens: 0, cost_usd: null, latency_ms: 1 },
  ai_run_id: "run-1",
});
const opts = { rfp_id: null, correlation_id: "c1" };

describe("Rerank modes (D-153)", () => {
  afterEach(() => {
    delete process.env.RERANK_MODE;
  });

  it("reads RERANK_MODE and falls back to the default on anything else", () => {
    process.env.RERANK_MODE = "each";
    expect(rerankMode()).toBe("each");
    process.env.RERANK_MODE = "nonsense";
    expect(rerankMode()).toBe("scale");
  });

  it("answers: one call, one yes/no per candidate, ranked by P(yes) on the 1 to 5 scale", async () => {
    const hits = [hit("topic_only", 1), hit("states_it", 2)];
    const calls: JudgeQuestion[][] = [];
    const gateway = {
      judge: async (_s: Record<string, unknown>, qs: JudgeQuestion[]) => {
        calls.push(qs);
        return result([
          { kind: "noul", id: "c1", probability: 0.1 },
          { kind: "noul", id: "c2", probability: 0.9 },
        ]);
      },
    };
    const ranked = await rerankWithJudge(gateway, "How are backups encrypted?", hits, { ...opts, mode: "answers" });
    expect(calls).toHaveLength(1);
    expect(calls[0].every((q) => q.kind === "noul")).toBe(true);
    expect(ranked.map((h) => h.content_item_id)).toEqual(["states_it", "topic_only"]);
    expect(ranked[0].score).toBeCloseTo(probabilityToScore(0.9));
  });

  it("each: one call per candidate, each seeing only its own answer", async () => {
    const hits = [hit("a", 1), hit("b", 2), hit("c", 3)];
    const seen: string[] = [];
    const gateway = {
      judge: async (state: Record<string, unknown>) => {
        const answer = String(state.answer);
        seen.push(answer);
        expect(state).not.toHaveProperty("candidates");
        return result([{ kind: "noul", id: "answers", probability: answer.startsWith("c") ? 0.95 : 0.2 }]);
      },
    };
    const ranked = await rerankWithJudge(gateway, "q", hits, { ...opts, mode: "each" });
    expect(seen).toHaveLength(3);
    expect(ranked[0].content_item_id).toBe("c");
  });

  it("each: a failed read leaves that candidate unscored; all failing keeps the word order", async () => {
    const hits = [hit("a", 1), hit("b", 2)];
    const partly = {
      judge: async (state: Record<string, unknown>) => {
        if (String(state.answer).startsWith("a")) throw new Error("provider error");
        return result([{ kind: "noul", id: "answers", probability: 0.8 }]);
      },
    };
    const ranked = await rerankWithJudge(partly, "q", hits, { ...opts, mode: "each" });
    expect(ranked.map((h) => [h.content_item_id, h.score === null])).toEqual([["b", false], ["a", true]]);

    const down = { judge: async () => { throw new Error("down"); } };
    const fallback = await rerankWithJudge(down, "q", hits, { ...opts, mode: "each" });
    expect(fallback.map((h) => h.content_item_id)).toEqual(["a", "b"]);
    expect(fallback.every((h) => h.score === null)).toBe(true);
  });
});
