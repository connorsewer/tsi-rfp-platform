import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { judge_labels } from "@/lib/domain/schema";
import type { AiGateway, JudgeResult } from "@/lib/ai-gateway/contracts";
import { drain } from "@/lib/chain/queue";
import { clearLabel, labelProgress, labeledEvalPairs, labelsCsv, lastLabeled, latestMeasurement, nextPair, recordLabel, samplePairsIntoStore, startMeasure } from "./label-store";
import { readLabeledPairs } from "./judge-labels";

function seed() {
  const db = openDb(":memory:");
  for (const [id, claim] of [["p-1", "TSI has 14 offices."], ["p-2", "We encrypt with AES-256."], ["p-3", "Staff are trained yearly."]] as const) {
    db.insert(judge_labels).values({ pair_id: id, claim, passage: `Passage for ${claim}`, source: "Company overview", shown: "green" }).run();
  }
  return db;
}

/** Jev agrees with "supports" on everything, at 0.9. */
const agreeing = {
  generate: async () => {
    throw new Error("no generate");
  },
  judge: async (_state, questions): Promise<JudgeResult> => ({
    adapter: "typesafe",
    calibrated: true,
    answers: questions.map((q) => ({ kind: "choice" as const, id: q.id, choice: "supports", probabilities: { supports: 0.9 } })),
    usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
    ai_run_id: "stub",
  }),
} as AiGateway;

describe("judge labels in the app (D-116)", () => {
  it("labels one pair at a time, in a stable order, and undoes the last", () => {
    const db = seed();
    expect(labelProgress(db)).toEqual({ total: 3, labeled: 0, skipped: 0, left: 3 });
    expect(nextPair(db)?.pair_id).toBe("p-1");
    expect(recordLabel(db, { pair_id: "p-1", label: "maybe", actor_id: "connor" })).toEqual({ ok: false, error: "Pick supports, says nothing, contradicts or skip." });
    expect(recordLabel(db, { pair_id: "p-1", label: "supports", actor_id: "connor" }).ok).toBe(true);
    expect(recordLabel(db, { pair_id: "p-2", label: "contradicts", note: " says AES-128 ", actor_id: "connor" }).ok).toBe(true);
    expect(recordLabel(db, { pair_id: "p-3", label: "skip", actor_id: "connor" }).ok).toBe(true);
    expect(labelProgress(db)).toEqual({ total: 3, labeled: 2, skipped: 1, left: 0 });
    expect(nextPair(db)).toBeUndefined();
    expect(labeledEvalPairs(db).map((p) => [p.id, p.expected])).toEqual([["p-1", "supports"], ["p-2", "contradicts"]]);

    const last = lastLabeled(db)!;
    expect(clearLabel(db, last.pair_id).ok).toBe(true);
    expect(labelProgress(db).left).toBe(1);
  });

  it("downloads as the sheet the eval script reads, skips left out", () => {
    const db = seed();
    recordLabel(db, { pair_id: "p-1", label: "says_nothing", actor_id: "connor" });
    recordLabel(db, { pair_id: "p-3", label: "skip", actor_id: "connor" });
    const sheet = readLabeledPairs(labelsCsv(db), "judge-labels.csv");
    expect(sheet.pairs.map((p) => [p.id, p.expected])).toEqual([["p-1", "says_nothing"]]);
    expect(sheet.unlabeled).toBe(1);
  });

  it("samples nothing from a database with no drafts", () => {
    expect(samplePairsIntoStore(openDb(":memory:"))).toEqual({ added: 0, available: 0 });
  });

  it("measures the labeled pairs in the background with the check's own question", async () => {
    const db = seed();
    expect(startMeasure(db, { gateway: agreeing })).toEqual({ ok: false, error: "Label some pairs first. Measure reads the labeled ones." });
    recordLabel(db, { pair_id: "p-1", label: "supports", actor_id: "connor" });
    recordLabel(db, { pair_id: "p-2", label: "says_nothing", actor_id: "connor" });
    expect(startMeasure(db, { gateway: agreeing }).ok).toBe(true);
    await drain(db);
    const m = latestMeasurement(db)!;
    expect(m.score).toMatchObject({ pairs: 2, failed: 0, agreement: 0.5, false_green: 1 });
    expect(m.lines.map((l) => l.line.view)).toEqual(["green", "red"]);
  });
});
