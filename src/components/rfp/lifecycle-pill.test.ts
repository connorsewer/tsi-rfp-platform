import { describe, expect, it } from "vitest";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { endedWord } from "./lifecycle-pill";

describe("a closed RFP's ending (design audit B8)", () => {
  it("reads how it ended in a word, never the state's own words", () => {
    expect(endedWord("lost_closed")).toBe("Lost");
    expect(endedWord("no_pursue_closed")).toBe("Not pursued");
    for (const state of CLOSED_STATES) expect(endedWord(state)).not.toMatch(/closed/i);
  });
});
