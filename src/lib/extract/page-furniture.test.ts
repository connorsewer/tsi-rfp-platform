import { describe, expect, it } from "vitest";
import { staysFurniture } from "./page-furniture";

const off = (ps: Array<{ text: string; page: number | null }>) => [...staysFurniture(ps, () => true)].map((p) => p.text);

describe("staysFurniture (D-347)", () => {
  it("keeps a cover page off the furniture list: title, solicitation number, dates, the cover table", () => {
    expect(
      off([
        { text: "State of Minnesota", page: 1 },
        { text: "REQUEST FOR PROPOSAL", page: 1 },
        { text: "SWIFT Event # 2000018796", page: 1 },
        { text: "Date Posted: 10/27/2026", page: 1 },
        { text: "SUBMISSION DEADLINE\tNovember 3, 2026", page: 1 },
      ]),
    ).toEqual([]);
  });

  it("lets page numbers, page footers and a header's later copies stay furniture", () => {
    expect(
      off([
        { text: "7", page: 7 },
        { text: "ii", page: 2 },
        { text: "Page 3 of 15", page: 3 },
        { text: "Rev. April 2025 Page 1 of 7", page: 14 },
        { text: "RFP 2026-41 Confidential Page 4", page: 4 },
        { text: "RFP 2026-41 Confidential Page 5", page: 5 },
        { text: "RFP 2026-41 Confidential Page 6", page: 6 },
      ]),
    ).toEqual(["7", "ii", "Page 3 of 15", "Rev. April 2025 Page 1 of 7", "RFP 2026-41 Confidential Page 5", "RFP 2026-41 Confidential Page 6"]);
  });

  it("keeps a line said again on other pages as a row, and dates that differ apart", () => {
    expect(
      off([
        { text: "Proposals due: November 3, 2026, 2:00 p.m. CT", page: 1 },
        { text: "Proposals due: November 3, 2026, 2:00 p.m. CT", page: 6 },
        { text: "Proposals due: 11/03/2026", page: 2 },
        { text: "Proposals due: 12/01/2026", page: 3 },
        { text: "Proposals due: 01/05/2027", page: 4 },
      ]),
    ).toEqual([]);
  });

  it("keeps short instructions that name a page, a blank or an ellipsis as rows", () => {
    expect(
      off([
        { text: "Sign and return page 2 of 3", page: 2 },
        { text: "Complete all fields on page 3/4", page: 2 },
        { text: "Number of copies required ______ 5", page: 2 },
        { text: "Pricing must hold for Years 1…5", page: 2 },
      ]),
    ).toEqual([]);
  });

  it("keeps a sentence on a contents page as a row", () => {
    expect(off([{ text: "Contents", page: 1 }, { text: "Submit one original and 5 copies by email to bids@mn.gov.", page: 1 }])).toEqual(["Contents"]);
  });

  it("lets a table of contents stay furniture: its title, lines with leaders, and every line on its page", () => {
    expect(
      off([
        { text: "TABLE OF CONTENTS", page: 3 },
        { text: "SECTION 4 – MINIMUM QUALIFICATIONS ......................8", page: 3 },
        { text: "ATTACHMENT C: COST DETAIL……………………17", page: 3 },
        { text: "Solicitation Content", page: 3 },
        { text: "1.1. ITN Conditions\t4", page: 2 },
        { text: "Contents Page #", page: 2 },
      ]),
    ).toEqual(["TABLE OF CONTENTS", "SECTION 4 – MINIMUM QUALIFICATIONS ......................8", "ATTACHMENT C: COST DETAIL……………………17", "Solicitation Content", "1.1. ITN Conditions\t4", "Contents Page #"]);
  });

  it("asks nothing of a passage the read did not call furniture", () => {
    expect([...staysFurniture([{ text: "7", page: 1 }], () => false)]).toEqual([]);
  });

  it("does not call a sentence that mentions a page a footer", () => {
    expect(off([{ text: "Responses must not be longer than ten pages. Put your price on page 4 of 9 of Attachment C, and sign it.", page: 2 }, { text: "See page 4", page: 2 }])).toEqual([]);
  });
});
