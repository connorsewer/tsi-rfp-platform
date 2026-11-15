import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_PRICES } from "./settings";
import { CHARS_PER_TOKEN, estimateCostUsd, estimateInputTokens, jevCostUsd, JEV_USD_PER_MTOK } from "./spend";

/** The sum each estimator wrote by hand before it called `estimateCostUsd`. */
const byHand = (input: number, output: number, p: { input_per_million_usd: number; output_per_million_usd: number }) =>
  (input * p.input_per_million_usd + output * p.output_per_million_usd) / 1_000_000;

describe("estimates said before a press", () => {
  // A price set on Railway would change every Jev figure below, so each test starts from the list price.
  const clear = () => {
    delete process.env.TYPESAFE_PRICE_PER_CALL_USD;
    delete process.env.TYPESAFE_PRICE_PER_MTOK_USD;
  };
  beforeEach(clear);
  afterEach(clear);

  // The token counts the estimators assume for one call: Library Ask, intake classify, a draft, an expert question, a cleanup tag.
  const CALLS = [
    { input: 2_400 / CHARS_PER_TOKEN + 1_000, output: 800 },
    { input: 2_500, output: 400 },
    { input: 6_000, output: 1_200 },
    { input: 1_500, output: 500 },
    { input: 4_120 / CHARS_PER_TOKEN + 600, output: 200 },
  ];

  it("price a call exactly as the sum the estimators wrote by hand, for every priced model, on every call they estimate", () => {
    for (const [model, price] of Object.entries(DEFAULT_PRICES))
      for (const c of CALLS) expect(estimateCostUsd(c.input, c.output, price), model).toBe(byHand(c.input, c.output, price));
  });

  it("price a long prompt at the long-prompt price, which the old sum missed", () => {
    const priced = Object.values(DEFAULT_PRICES).find((p) => p.long_prompt);
    expect(priced).toBeDefined();
    const over = priced!.long_prompt!.over_input_tokens + 1;
    expect(estimateCostUsd(over, 0, priced!)).toBeCloseTo((over * priced!.long_prompt!.input_per_million_usd) / 1_000_000, 12);
  });

  it("count tokens as four characters, rounded up", () => {
    expect(CHARS_PER_TOKEN).toBe(4);
    expect(estimateInputTokens("x".repeat(9))).toBe(Math.ceil(9 / 4));
  });

  it("add up Jev reads one by one to the same total at the list price", () => {
    const reads = [310, 1_250, 4_000];
    const total = reads.reduce((n, t) => n + t, 0);
    expect(reads.reduce((n, t) => n + jevCostUsd(t), 0)).toBeCloseTo((total * JEV_USD_PER_MTOK) / 1_000_000, 12);
  });

  it("count a set price per call once for every read, as the charge does", () => {
    process.env.TYPESAFE_PRICE_PER_CALL_USD = "0.002";
    const reads = [310, 1_250, 4_000];
    expect(reads.reduce((n, t) => n + jevCostUsd(t), 0)).toBeCloseTo(3 * 0.002, 12);
    // The single sum the company-name scope check priced before counted it once.
    expect(jevCostUsd(reads.reduce((n, t) => n + t, 0))).toBe(0.002);
  });
});
