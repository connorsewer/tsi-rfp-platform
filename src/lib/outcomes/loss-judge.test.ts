import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { ai_runs, outcome_records, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import { lossText, lossThemes, pickedThemes } from "./lessons";
import { reasonWithThemes } from "./loss-themes";
import { LOSS_QUESTIONS, readLossOnRecord, readLossThemes } from "./loss-judge";
import type { TrackRecord } from "./outcomes";

const LATE = "Submitted two hours after the deadline because of a portal outage.";

function stub(probs: Record<string, number>, calls: JudgeQuestion[][] = []): Pick<AiGateway, "judge"> {
  return {
    async judge(_state, questions): Promise<JudgeResult> {
      calls.push(questions);
      return {
        adapter: "typesafe",
        calibrated: true,
        answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: probs[q.id] ?? 0.1 })),
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
        ai_run_id: "stub",
      };
    },
  };
}

const record = (reasons: string[]): TrackRecord => ({
  issuer: { won: 0, lost: reasons.length },
  line_of_business: { won: 0, lost: reasons.length },
  all: { won: 0, lost: reasons.length },
  since: null,
  questions: 0,
  lines: reasons.map((reason, i) => ({
    rfp_id: `r${i}`,
    rfp_name: `R${i}`,
    issuer_name: "I",
    final_outcome: "lost",
    same_issuer: true,
    same_line: true,
    same_entity: false,
    same_type: false,
    shared_questions: 0,
    reason,
    what_to_change: null,
    what_worked: null,
    awarded_to: null,
    award_price: null,
    award: null,
    at: null,
    answers: 0,
    from_crm: false,
  })),
});

describe("readLossThemes (D-040)", () => {
  it("reads each loss once with one question per theme", async () => {
    const db = openDb(":memory:");
    const calls: JudgeQuestion[][] = [];
    const reads = await readLossThemes(db, stub({ compliance: 0.95 }, calls), [LATE, LATE], { rfp_id: null, correlation_id: "c", read_new: true });
    expect(reads.get(LATE)).toEqual(["compliance"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].map((q) => q.id)).toEqual(["price", "incumbent", "experience", "compliance", "approach"]);
  });

  it("reuses a stored read and makes no new call when told not to", async () => {
    const db = openDb(":memory:");
    db.insert(ai_runs)
      .values({
        correlation_id: "c",
        task_id: "JUDGE",
        task_version: "1.0.0",
        kind: "judge",
        provider: "openai",
        model_id: "jev",
        judge_adapter: "typesafe",
        prompt_hash: judgePromptHash({ loss_reason: LATE }, LOSS_QUESTIONS),
        schema_version: "1",
        status: "ok",
        output: { answers: [{ kind: "noul", id: "incumbent", probability: 0.9 }] },
      })
      .run();
    const calls: JudgeQuestion[][] = [];
    const reads = await readLossThemes(db, stub({}, calls), [LATE, "Lost on cost."], { rfp_id: null, correlation_id: "c", read_new: false });
    expect(reads.get(LATE)).toEqual(["incumbent"]);
    expect(reads.has("Lost on cost.")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("calls a loss with no theme over the line other", async () => {
    const reads = await readLossThemes(openDb(":memory:"), stub({}), ["No feedback given."], { rfp_id: null, correlation_id: "c", read_new: true });
    expect(reads.get("No feedback given.")).toEqual(["other"]);
  });
});

describe("readLossOnRecord (audit D-06)", () => {
  afterEach(() => vi.unstubAllEnvs());

  function lost(reason: string) {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Old bid", issuer_name: "City" }).returning().get();
    db.insert(outcome_records).values({ rfp_id: rfp.rfp_id, final_outcome: "lost", outcome_reason: reason, confirmed_at: "2026-01-01T00:00:00Z" }).run();
    return { db, rfp_id: rfp.rfp_id };
  }

  it("asks Jev about a recorded loss when it is recorded", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "set");
    const { db, rfp_id } = lost(LATE);
    const calls: JudgeQuestion[][] = [];
    await readLossOnRecord(db, stub({ compliance: 0.95 }, calls), rfp_id);
    expect(calls).toHaveLength(1);
  });

  it("makes no call without the TypeSafe key", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "");
    const { db, rfp_id } = lost(LATE);
    const calls: JudgeQuestion[][] = [];
    await readLossOnRecord(db, stub({}, calls), rfp_id);
    expect(calls).toHaveLength(0);
  });
});

describe("lossThemes with Jev's reads", () => {
  it("uses Jev's themes where it has them and the keyword rules elsewhere", () => {
    const r = record([LATE, "Lost on cost."]);
    // The keyword rules miss the late submission.
    expect(lossThemes(r)).toEqual([
      { theme: "other", count: 1 },
      { theme: "price", count: 1 },
    ]);
    expect(lossThemes(r, new Map([[LATE, ["compliance" as const]]]))).toEqual([
      { theme: "compliance", count: 1 },
      { theme: "price", count: 1 },
    ]);
  });

  it("keeps the keyword themes when the judge is down", async () => {
    const reads = await readLossThemes(openDb(":memory:"), { judge: async () => Promise.reject(new Error("down")) }, [LATE], { rfp_id: null, correlation_id: "c", read_new: true });
    expect(reads.size).toBe(0);
  });
});

describe("ticked loss reasons (D-043)", () => {
  it("reads the ticked themes back and keeps the note apart", () => {
    expect(pickedThemes(reasonWithThemes(["price", "incumbent"], "Their rate was lower."))).toEqual({ picked: ["price", "incumbent"], note: "Their rate was lower." });
    expect(pickedThemes(reasonWithThemes(["compliance"], ""))).toEqual({ picked: ["compliance"], note: "" });
    expect(pickedThemes("Lost on cost. Next time lead with savings.")).toEqual({ picked: [], note: "Lost on cost. Next time lead with savings." });
    expect(pickedThemes(null)).toEqual({ picked: [], note: "" });
  });

  it("sends Jev only the free text", () => {
    const [line] = record([reasonWithThemes(["price"], LATE)]).lines;
    expect(lossText(line)).toBe(LATE);
    expect(lossText({ reason: "Price", what_to_change: null })).toBe("");
  });

  it("counts ticked themes as they are and adds what the note shows", () => {
    const r = record([reasonWithThemes(["price"], LATE), reasonWithThemes(["incumbent"], ""), reasonWithThemes(["other"], "")]);
    expect(lossThemes(r, new Map([[LATE, ["compliance" as const]]]))).toEqual([
      { theme: "compliance", count: 1 },
      { theme: "incumbent", count: 1 },
      { theme: "other", count: 1 },
      { theme: "price", count: 1 },
    ]);
    // A note Jev reads as none of the themes adds nothing to a ticked theme.
    expect(lossThemes(record([reasonWithThemes(["price"], "No feedback.")]), new Map([["No feedback.", ["other" as const]]]))).toEqual([{ theme: "price", count: 1 }]);
  });
});
