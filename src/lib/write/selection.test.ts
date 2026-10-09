import { describe, expect, it } from "vitest";
import { askExpertLabel, passageNote, passageOf, PASSAGE_CHARS } from "./selection";

describe("the selection bar's passage", () => {
  it("folds the selected words to one line and ignores a stray click", () => {
    expect(passageOf("  We recover\n 31%  of placements. ")).toBe("We recover 31% of placements.");
    expect(passageOf(" a ")).toBeNull();
    expect(passageOf("x".repeat(PASSAGE_CHARS * 2))!.length).toBeLessThanOrEqual(PASSAGE_CHARS + 1);
  });

  it("aims a revision at the passage and keeps the rest of the answer", () => {
    const note = passageNote("tighten", "In terms of the overall process, our system has the ability to show who holds each account.");
    expect(note).toContain("fewer words");
    expect(note).toContain('"In terms of the overall process');
    expect(note).toContain("Leave the rest of the answer as it is.");
    expect(passageNote("voice", "x y z")).toContain("TSI's voice");
  });

  it("names the expert by first name, or asks the subject area's owner", () => {
    expect(askExpertLabel("Ryan Torres")).toBe("Ask Ryan");
    expect(askExpertLabel(null)).toBe("Ask an expert");
  });
});
