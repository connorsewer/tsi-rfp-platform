import { describe, expect, it } from "vitest";
import { heldByWords, holdBack, masked, MONEY_LEFT, priceLeft, type ProposalBlock } from "./hold-back";

const body = (id: number, text: string, extra: Partial<ProposalBlock> = {}): ProposalBlock => ({ id, kind: "paragraph", text, level: 99, ...extra });
const heading = (id: number, text: string, level = 1): ProposalBlock => ({ id, kind: "heading", text, level });
const row = (id: number, text: string, table = 1): ProposalBlock => ({ id, kind: "table_row", text, level: 99, table });

describe("hold-back: figures only (Connor, Nov 4; D-552)", () => {
  it("holds a figure beside a charge word, in figures or in words, in English or French", () => {
    for (const t of [
      "Our contingency fee is 22% of amounts recovered.",
      "Our contingency fee is twenty-two percent of amounts recovered.",
      "We charge twenty-five cents per letter, and nothing for calls.",
      "Nos frais de recouvrement sont de 25 % des montants récupérés.",
      "Pricing confidential: CAD 2.50 per account",
      "Recovery fee: $1,007.56 per hour of attorney time.",
      "Training Rate: $42.80, Production Rate: $42.80.",
      "The fee is $____ per account.",
      // A charge word in one cell and its figure in the next, or in the sentence before (builder's pass, Nov 18).
      "Contingency fee | 25%",
      "Our pricing is simple. Primary accounts are billed at 18% of amounts collected.",
      "Accounts are billed at 18% of amounts collected.",
    ])
      expect(heldByWords(t), t).not.toBeNull();
  });

  it("reads text about how TSI charges when it states no figure, and figures that are not prices", () => {
    for (const t of [
      "TSI works on a contingency basis, and invoices monthly.",
      "TSI recovered 95% of the accounts it located in the last program year.",
      "Liquidation Rate: 45% current performance; 50% target performance",
      "Settlement Rate: 30% current performance; 35% target performance • Skip Rate: 15%",
      "• Sustained FCR rates above 85% by equipping agents with information.",
      "Federal statutory income tax rate 21.0% 21.0%",
      "Our solution is cost-effective and runs at no additional cost to the client.",
    ])
      expect(heldByWords(t), t).toBeNull();
  });

  it("holds every row with a figure in a table headed by a charge, and a table that is mostly prices", () => {
    const blocks = holdBack([row(1, "Service | Rate"), row(2, "Primary placements | 18%"), row(3, "Litigation | 33.5%"), row(4, "Reporting | Monthly")]);
    expect(blocks.map((b) => b.held ?? null)).toEqual(["figure in a price table", "figure in a price table", "figure in a price table", null]);
    const mostly = holdBack([row(1, "A | fee of 10%", 2), row(2, "B | fee of 12%", 2), row(3, "C | plain", 2)]);
    expect(mostly.every((b) => b.held)).toBe(true);
  });

  it("does not hold a work-measure table", () => {
    const blocks = holdBack([row(1, "Measure | Current | Target"), row(2, "Liquidation Rate | 45% | 50%"), row(3, "Promise Rate | 50% | 55%")]);
    expect(blocks.some((b) => b.held)).toBe(false);
  });

  it("holds figures under a price heading, until the next heading at its level, and reads words there with no figure", () => {
    const blocks = holdBack([
      heading(1, "Pricing"),
      body(2, "Our rates are competitive and include all postage and printing."),
      body(3, "Volume discounts apply above ten thousand accounts."),
      body(4, "We bill 18 on each placement."),
      heading(5, "Company"),
      body(6, "TSI has served clients since 1970."),
    ]);
    expect(blocks.map((b) => b.held ?? null)).toEqual([null, null, "figure under a price heading", "figure under a price heading", null, null]);
  });
});

describe("masked: what the model sees", () => {
  it("hides a number written in words, and the guard refuses digits in any script", () => {
    expect(masked("TSI charges twelve per loan placed.")).toBe("TSI charges [figure] per loan placed.");
    expect(priceLeft(masked("TSI charges twelve per loan placed."))).toBe(false);
    expect(priceLeft("Fees are ０．５％")).toBe(true);
    expect(masked("TSI charges a dozen dollars a file.")).toBe("TSI charges a [figure] a file.");
  });

  it("replaces every amount of money and every figure beside a charge word, and keeps table cells apart", () => {
    const out = masked("Value of the contract | Value Apprx. $9,300,000 | Annually $1.4M, with $190k more");
    expect(out).toBe("Value of the contract | Value Apprx. [figure] | Annually [figure], with [figure] more");
    expect(MONEY_LEFT.test(out)).toBe(false);
    expect(masked("manages more than $44 billion in receivables")).toBe("manages more than [figure] in receivables");
    expect(masked("Net change in cash | 5,031 | (3,417) | 380.00")).toBe("Net change in cash | [figure] | ([figure]) | [figure]");
  });

  it("masks a figure whose charge word is in the cell before", () => {
    expect(masked("Contingency fee | 25%")).toBe("Contingency fee | [figure]");
  });

  it("masks every figure, priced or not, so no number leaves the app (Code review, Nov 18)", () => {
    expect(masked("TSI recovered 95% of the accounts it located since 1970.")).toBe("TSI recovered [figure] of the accounts it located since [figure].");
    expect(masked("Our fee is eighteen and a half per cent of recoveries.")).not.toMatch(/eighteen|per cent/);
    for (const t of ["TSI will be paid 18% of all amounts recovered on placed accounts.", "Primary placements | 22.5% | Secondary placements | 30%", "Tier 2 | 22.5% | 30%", "See Section 4.2.1 and COVID19 notes."]) {
      const out = masked(t);
      expect(out, t).not.toMatch(/\d/);
      expect(priceLeft(out), t).toBe(false);
    }
    expect(priceLeft("paid 18% of collections")).toBe(true);
  });

  it("holds every row with a figure on a sheet named for prices, however long the sheet", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i + 2, `Placement type ${i + 1} | ${10 + i}%`));
    const blocks = holdBack([{ id: 1, kind: "sheet", text: "Pricing", level: 1 }, row(2, "Exhibit B | Placement tiers"), ...rows.map((r) => ({ ...r, id: r.id + 1 }))]);
    expect(blocks.slice(2).every((b) => b.held)).toBe(true);
  });
});
