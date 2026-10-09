import { describe, expect, it } from "vitest";
import { addPicked, pickedBytes, pickedKey, pickedLine, removePicked } from "./picked-files";

const file = (name: string, size: number, lastModified = 1) => ({ name, size, lastModified });
const rfp = file("RFP.pdf", 2 * 1_048_576);
const pricing = file("Pricing.xlsx", 300 * 1024);
const forms = file("Forms.docx", 1_048_576);

describe("what a file control holds between picks", () => {
  it("adds a second pick to the first instead of replacing it", () => {
    const first = addPicked([], [rfp], true);
    const both = addPicked(first, [pricing, forms], true);
    expect(both.map((f) => f.name)).toEqual(["RFP.pdf", "Pricing.xlsx", "Forms.docx"]);
  });

  it("keeps a file picked twice once, and tells same-named files apart by size or date", () => {
    expect(addPicked([rfp], [rfp, file("RFP.pdf", 2 * 1_048_576)], true)).toHaveLength(1);
    expect(addPicked([rfp], [file("RFP.pdf", 10), file("RFP.pdf", 2 * 1_048_576, 2)], true)).toHaveLength(3);
  });

  it("replaces the pick on a one-file control", () => {
    expect(addPicked([rfp], [pricing, forms], false)).toEqual([pricing]);
  });

  it("removes one file and leaves the rest in order", () => {
    expect(removePicked([rfp, pricing, forms], pickedKey(pricing))).toEqual([rfp, forms]);
  });

  it("counts the whole list in the line beside the button", () => {
    expect(pickedLine([])).toBe("Nothing picked yet");
    expect(pickedLine([rfp])).toBe("1 file, 2.0 MB");
    expect(pickedLine([rfp, pricing, forms])).toBe("3 files, 3.3 MB");
    expect(pickedBytes([rfp, forms])).toBe(3 * 1_048_576);
  });
});
