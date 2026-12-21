import { describe, expect, it } from "vitest";
import { misplacedRuns, passagesFromPdfRuns, type PdfPageRuns, type PdfRun } from "./pdf-layout";
import { countChars, type Passage } from "./types";

/** A page built run by run, in the order the file draws them. */
function page(n: number, runs: Omit<PdfRun, "i" | "w" | "upright" | "font">[] & Partial<PdfRun>[]): PdfPageRuns {
  return {
    page: n,
    width: 612,
    height: 792,
    runs: runs.map((r, i) => ({ i, w: r.str.length * r.size * 0.5, upright: true, font: r.bold ? "Arial-Bold" : "Arial", ...r })),
  };
}
const t = (str: string, x: number, y: number, extra: Partial<PdfRun> = {}) => ({ str, x, y, size: 9, bold: false, ...extra });
const b = (str: string, x: number, y: number) => t(str, x, y, { bold: true });

/** The structural promise: every run with text is in exactly one passage, and no character is lost or added. */
function expectFullCoverage(pages: PdfPageRuns[], passages: Passage[]) {
  const owner = new Map<string, number>();
  passages.forEach((p, k) => {
    for (const span of p.anchor) {
      if (!("runs" in span)) continue;
      for (const [from, to] of span.runs)
        for (let i = from; i <= to; i++) {
          const key = `${span.page}:${i}`;
          expect(owner.has(key), `run ${key} in two passages`).toBe(false);
          owner.set(key, k);
        }
    }
  });
  for (const pg of pages) for (const r of pg.runs) if (r.str.trim()) expect(owner.has(`${pg.page}:${r.i}`), `run ${pg.page}:${r.i} "${r.str}" in no passage`).toBe(true);
  expect(misplacedRuns(pages, passages)).toBe(0);
  const source = pages.reduce((n, pg) => n + pg.runs.reduce((k, r) => k + countChars(r.str), 0), 0);
  expect(passages.reduce((n, p) => n + p.chars, 0)).toBe(source);
}

describe("passagesFromPdfRuns", () => {
  it("joins list numbers drawn after the page's prose back to their items, with the bold title (Bonfire, FAU)", () => {
    const pages = [
      page(4, [
        t("The following Prerequisites are required:", 62.7, 693),
        b("EXECUTION", 78.4, 682.6),
        t(" ", 130.9, 682.6, { bold: true }),
        b("OF", 317.6, 682.6),
        b("PROPOSAL:", 78.4, 672.5),
        t(" ", 131.9, 672.5),
        t("All responses must be submitted using the electronic sourcing system. All costs are the", 135.7, 672.5),
        t("Proposer's.", 78.4, 662.5),
        b("DISPOSITION OF PROPOSALS:", 78.4, 652.4),
        t(" ", 217.9, 652.4),
        t("All proposals become the property of Florida Atlantic University.", 222.6, 652.4),
        t("1.", 68.4, 682.6),
        t("2.", 68.4, 652.4),
      ]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    expect(ps.map((p) => [p.shape, p.label])).toEqual([
      ["paragraph", null],
      ["list_item", "1"],
      ["list_item", "2"],
    ]);
    expect(ps[1].text).toBe("1. EXECUTION OF PROPOSAL: All responses must be submitted using the electronic sourcing system. All costs are the Proposer's.");
    expect(ps[1].style.lead).toBe("EXECUTION OF PROPOSAL:");
    expect(ps[1].text.slice(ps[1].body_start)).toMatch(/^EXECUTION OF/);
    expect(ps[2].text).toBe("2. DISPOSITION OF PROPOSALS: All proposals become the property of Florida Atlantic University.");
    expect(ps[1].anchor).toEqual([{ page: 4, runs: [[1, 7], [11, 11]], box: expect.any(Array) }]);
  });

  it("ends a numbered bold heading where plain text starts, and starts a new item at the next number", () => {
    const pages = [
      page(12, [
        b("2. Medical Billing Services", 63, 613),
        b("2.1 Charge Capture and Coding Support", 63, 599),
        t("The Contractor shall:", 63, 586),
        t("Review submitted charges for completeness and accuracy.", 78, 575),
        t("Validate CPT, HCPCS, and ICD-10 coding consistency.", 78, 565),
        t("•", 73, 575),
        t("•", 73, 565),
      ]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    expect(ps.map((p) => [p.shape, p.label, p.text])).toEqual([
      ["heading", "2", "2. Medical Billing Services"],
      ["heading", "2.1", "2.1 Charge Capture and Coding Support"],
      ["paragraph", null, "The Contractor shall:"],
      ["list_item", null, "• Review submitted charges for completeness and accuracy."],
      ["list_item", null, "• Validate CPT, HCPCS, and ICD-10 coding consistency."],
    ]);
    expect(ps[3].style.bullet).toBe(true);
  });

  it("keeps a citation that wraps to the start of a line inside its sentence", () => {
    const pages = [
      page(4, [
        t("Any material submitted will become a public document pursuant", 78, 109),
        t("Section 119.07, F.S. This includes material that the Proposer might consider confidential.", 78, 99),
      ]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expect(ps).toHaveLength(1);
    expect(ps[0].label).toBeNull();
  });

  it("marks page numbers and repeated running heads as furniture, never dropping them", () => {
    const pages = [1, 2, 3].map((n) =>
      page(n, [
        t("ITN NO: 6790-6 COLLECTION SERVICES", 72, 760),
        t(`Body text on page ${n} that ends here.`, 72, 600),
        t(String(n), 300, 24, { size: 12 }),
      ]),
    );
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    expect(ps.filter((p) => p.shape === "furniture").map((p) => p.text)).toEqual(["ITN NO: 6790-6 COLLECTION SERVICES", "1", "ITN NO: 6790-6 COLLECTION SERVICES", "2", "ITN NO: 6790-6 COLLECTION SERVICES", "3"]);
    expect(ps.filter((p) => p.shape === "paragraph")).toHaveLength(3);
  });

  it("reads aligned columns as table rows, a wrapped cell staying in its row", () => {
    const pages = [
      page(3, [
        b("Event Name", 67, 387, ),
        b("Duration", 187, 387),
        b("Description", 351, 387),
        t("Open Date", 67, 361),
        t("Oct 5th 2026", 187, 361),
        t("Posting date for the", 351, 361),
        t("Opportunity", 351, 350),
        t("Close Date", 67, 337),
        t("Nov 2nd 2026", 187, 337),
        t("Deadline for Submissions", 351, 337),
      ]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    expect(ps.map((p) => [p.shape, p.text])).toEqual([
      ["table_row", "Event Name\tDuration\tDescription"],
      ["table_row", "Open Date\tOct 5th 2026\tPosting date for the Opportunity"],
      ["table_row", "Close Date\tNov 2nd 2026\tDeadline for Submissions"],
    ]);
  });

  it("carries a sentence over a page break into one passage spanning both pages", () => {
    const pages = [
      page(7, [t("Questions regarding the ITN document should be submitted in the", 63, 100), t("7", 300, 24, { size: 12 })]),
      page(8, [t("Q&A Board section of this electronic sourcing system.", 63, 774), t("8", 300, 24, { size: 12 })]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    const body = ps.filter((p) => p.shape !== "furniture");
    expect(body).toHaveLength(1);
    expect(body[0].text).toBe("Questions regarding the ITN document should be submitted in the Q&A Board section of this electronic sourcing system.");
    expect([body[0].page, body[0].page_end]).toEqual([7, 8]);
    expect(body[0].anchor.map((s) => ("page" in s ? s.page : 0))).toEqual([7, 8]);
  });

  it("starts a new passage after a finished item, not inside a sentence that wraps", () => {
    const pages = [
      page(1, [
        t("Methods of payment:", 63, 250),
        t("• net 40 – Check, ACH", 63, 237),
        t("• net 10 - SUA", 63, 223),
        t("For additional information, please see the flyer.", 63, 210),
      ]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    expect(ps.map((p) => p.text)).toEqual(["Methods of payment:", "• net 40 – Check, ACH", "• net 10 - SUA", "For additional information, please see the flyer."]);
  });

  it("keeps a word broken at the end of a line whole", () => {
    const ps = passagesFromPdfRuns([page(1, [t("may be declared non-", 63, 536), t("responsive, and rejected.", 63, 522)])]);
    expect(ps[0].text).toBe("may be declared non-responsive, and rejected.");
  });

  it("puts every run of a page in a passage even when it is only spaces, rotated, or alone", () => {
    const pages = [page(1, [t(" ", 10, 700), t("CONFIDENTIAL", 20, 400, { upright: false }), t("x", 300, 300), t("", 0, 0)])];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
  });
});

describe("passagesFromPdfRuns, table rows with a number drawn apart", () => {
  it("keeps the number in the row's text", () => {
    const pages = [
      page(2, [
        t("Mandatory insurance", 90, 500),
        t("Yes", 300, 500),
        t("Escrow agreement", 90, 486),
        t("No", 300, 486),
        t("1.", 70, 500),
        t("2.", 70, 486),
      ]),
    ];
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    expect(ps.map((p) => [p.shape, p.label, p.text])).toEqual([
      ["table_row", "1", "1.\tMandatory insurance\tYes"],
      ["table_row", "2", "2.\tEscrow agreement\tNo"],
    ]);
  });
});

describe("misplacedRuns", () => {
  it("counts a run left out or put in two passages", () => {
    const pages = [page(1, [t("1. One.", 72, 700), t("2. Two.", 72, 686)])];
    const ps = passagesFromPdfRuns(pages);
    expect(ps).toHaveLength(2);
    expect(misplacedRuns(pages, ps)).toBe(0);
    expect(misplacedRuns(pages, ps.slice(1))).toBe(1);
    expect(misplacedRuns(pages, [...ps, ps[0]])).toBe(1);
  });
});

describe("a title on its own first line (Fix 2)", () => {
  const titles = (pages: PdfPageRuns[]) => {
    const ps = passagesFromPdfRuns(pages);
    expectFullCoverage(pages, ps);
    return ps.map((p) => [p.text.slice(0, 30), p.style.title_line ?? null]);
  };

  it("names the short title over the item's words, without its number (Oakland)", () => {
    const ps = passagesFromPdfRuns([
      page(3, [
        t("4.", 72, 700),
        t("Legal Collections and Post-Judgment Services", 90, 700),
        t("Describe the criteria for recommending legal action, the steps taken before filing,", 90, 688),
        t("and how the City is kept informed while a case is open.", 90, 676),
      ]),
    ]);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ label: "4", style: { title_line: "Legal Collections and Post-Judgment Services" } });
  });

  it("leaves an address, a sentence that wraps early, a full first line and a one-line item alone", () => {
    expect(
      titles([
        page(1, [
          t("Purchasing Department", 72, 700),
          t("Auburn Hills, MI 48326", 72, 688),
          t("Proposals must be received by", 72, 660),
          t("November 12, 2026 at 2 PM local time at the office named above, or they are late.", 72, 648),
          t("The Contractor will keep every record of the work for five years after the contract", 72, 620),
          t("Ends, and give the City a copy of any record it asks for within ten days.", 72, 608),
          t("Describe your approach to collections.", 72, 580),
        ]),
      ]).map(([, title]) => title),
    ).toEqual([null, null, null, null]);
  });

  it("does not name a title over a bulleted list or over a table", () => {
    const out = titles([
      page(1, [
        t("Required Insurance", 72, 700),
        t("•", 72, 680),
        t("General liability of at least one million dollars for each claim made against the firm.", 84, 680),
        t("Fee Schedule", 72, 650),
        t("Service", 72, 630),
        t("Rate", 300, 630),
        t("Collections", 72, 618),
        t("20%", 300, 618),
      ]),
    ]);
    expect(out.filter(([, title]) => title !== null)).toEqual([]);
  });
});
