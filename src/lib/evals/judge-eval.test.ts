import { describe, expect, it } from "vitest";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { buildPairs, changeANumber, readPairs, scoreReads } from "./judge-eval";

const long = (topic: string, n: number) =>
  `${topic} is handled by a dedicated team of ${n} trained specialists working across three regions. ` + `Further detail on ${topic} appears in the attached policy and is reviewed every year by the security office. `.repeat(3);

describe("judge eval (AI plan phase 2)", () => {
  it("changes a number so the sentence is plainly false", () => {
    expect(changeANumber("We employ 12,000 people worldwide.")).toBe("We employ 4,000 people worldwide.");
    expect(changeANumber("Founded in 2003 in Ohio.")).toBe("Founded in 1996 in Ohio.");
    expect(changeANumber("No numbers here at all.")).toBeNull();
    // Lowering a floor keeps it true, so a floor goes up.
    expect(changeANumber("TSI has more than 50 years of experience.")).toBe("TSI has more than 151 years of experience.");
    expect(changeANumber("We run 30+ sites.")).toBe("We run 91+ sites.");
  });

  it("builds pairs of each kind from library entries", () => {
    const entries = ["Encryption", "Backups", "Payroll", "Hiring", "Training"].map((t, i) => ({ id: `e${i}`, text: long(t, 40 + i) }));
    const pairs = buildPairs(entries, 2);
    expect(pairs.filter((p) => p.expected === "supports")).toHaveLength(2);
    expect(pairs.filter((p) => p.expected === "contradicts")).toHaveLength(2);
    expect(pairs.filter((p) => p.expected === "says_nothing")).toHaveLength(2);
    const c = pairs.find((p) => p.expected === "contradicts")!;
    expect(c.claim).not.toBe(pairs.find((p) => p.id === `s-${c.id.slice(2)}`)!.claim);
  });

  it("scores reads: agreement, red recall and false reds", async () => {
    const pairs = [
      { id: "1", claim: "a", source_passage: "x", expected: "supports" as const, origin: "t" },
      { id: "2", claim: "b", source_passage: "x", expected: "contradicts" as const, origin: "t" },
      { id: "3", claim: "c", source_passage: "x", expected: "says_nothing" as const, origin: "t" },
      { id: "4", claim: "d", source_passage: "x", expected: "contradicts" as const, origin: "t" },
    ];
    const answers: Record<string, string> = { a: "supports", b: "contradicts", c: "contradicts", d: "says_nothing" };
    const gateway = {
      judge: async (state: Record<string, unknown>) =>
        ({ answers: [{ id: "citation", kind: "choice", choice: answers[state.claim as string], probabilities: { [answers[state.claim as string]]: 0.9 } }], calibrated: true, usage: {} }) as unknown as JudgeResult,
    };
    const reads = await readPairs(gateway, pairs, { correlation_id: "t", accept: 0.7 });
    const score = scoreReads(reads);
    expect(score.agreement).toBe(0.5);
    expect(score.red_recall).toBe(0.5);
    expect(score.false_red).toBe(0.5);
    expect(score.green_recall).toBe(1);
    expect(score.false_green).toBe(0);
  });
});
