import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway, JudgeResult } from "@/lib/ai-gateway/contracts";
import { answersInReview } from "@/lib/today/detail";
import { bindingCheck, bindingPromptHash, storedBinding } from "./binding";

const FEE = "State your contingency fee.";
const HISTORY = "Provide a brief history of your company.";

function stub(probability: number): Pick<AiGateway, "judge"> {
  return {
    async judge(_state, questions): Promise<JudgeResult> {
      return {
        adapter: "typesafe",
        calibrated: true,
        answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability })),
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
        ai_run_id: "stub",
      };
    },
  };
}

function logRead(db: Db, requirement: string, answer: string, probability: number) {
  db.insert(ai_runs)
    .values({
      correlation_id: "c",
      task_id: "JUDGE",
      task_version: "1.0.0",
      kind: "judge",
      provider: "openai",
      model_id: "jev",
      judge_adapter: "typesafe",
      prompt_hash: bindingPromptHash(requirement, answer),
      schema_version: "1",
      status: "ok",
      output: { answers: [{ kind: "noul", id: "binding", probability }] },
    })
    .run();
}

describe("commits-TSI read (D-044)", () => {
  it("reads one yes/no over the requirement and the draft", async () => {
    expect((await bindingCheck(stub(0.93), FEE, "14.5% of amounts collected.", { rfp_id: null, correlation_id: "c" }))?.probability).toBe(0.93);
    expect(await bindingCheck({ judge: async () => Promise.reject(new Error("down")) }, FEE, "x", { rfp_id: null, correlation_id: "c" })).toBeNull();
  });

  it("finds the stored read, falling back to the version an edit came from", () => {
    const db = openDb(":memory:");
    logRead(db, FEE, "14.5% of amounts collected.", 0.93);
    const reads = storedBinding(db, [
      { key: "edited", requirement: FEE, answers: ["14.5%, fixed for the term.", "14.5% of amounts collected."] },
      { key: "unread", requirement: HISTORY, answers: ["Founded in 1981."] },
    ]);
    expect(reads.get("edited")).toBe(0.93);
    expect(reads.has("unread")).toBe(false);
  });

  it("puts the answers that commit TSI first on Today, clean ones still ahead of flagged", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "TSI_CANADA", lifecycle_state: "owner_review", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    const add = (ordinal: number, text: string, answer: string, flagged = false) => {
      const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", source_label: `Q${ordinal + 1}` }).returning().get();
      db.insert(response_items)
        .values({
          rfp_id: rfp.rfp_id,
          requirement_id: req.requirement_id,
          response_text: answer,
          status: "drafted",
          governance_flags: flagged ? [{ kind: "citation_check", verdict: "amber", claim_text: "c", detail: "d" }] : [],
          required_domain_reviews: [],
          source_reference_ids: [],
        })
        .run();
    };
    add(0, HISTORY, "Founded in 1981.");
    add(1, FEE, "14.5% of amounts collected.");
    add(2, "Confirm your insurance limits.", "$10 million in cyber cover.", true);
    add(3, "List your offices.", "Horsham and Norcross.", true);
    logRead(db, FEE, "14.5% of amounts collected.", 0.93);
    logRead(db, "Confirm your insurance limits.", "$10 million in cyber cover.", 0.9);
    logRead(db, HISTORY, "Founded in 1981.", 0.06);
    const order = answersInReview(db, rfp.rfp_id);
    expect(order.map((a) => a.label)).toEqual(["Q2", "Q1", "Q3", "Q4"]);
    expect(order.map((a) => a.binding)).toEqual([true, false, true, false]);
  });
});
