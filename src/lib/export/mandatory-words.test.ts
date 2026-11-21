import { describe, expect, it } from "vitest";
import { mandatoryWords } from "@/lib/rfp/open-work-lines";

const row = (id: string) => ({ id, ref: `#${id}` });

describe("S-34: the mandatory row says each fact once", () => {
  it("names every open requirement when none is an undecided gate", () => {
    expect(mandatoryWords([row("1"), row("2")], new Set())).toBe("2 mandatory requirements still open: #1, #2.");
  });

  it("leaves the undecided gates to the gates row", () => {
    expect(mandatoryWords([row("1"), row("2"), row("3")], new Set(["2"]))).toBe("2 mandatory requirements still open besides the undecided gates: #1, #3.");
    expect(mandatoryWords([row("1"), row("2")], new Set(["2"]))).toBe("1 mandatory requirement still open besides the undecided gates: #1.");
  });

  it("says so when every open one is an undecided gate", () => {
    expect(mandatoryWords([row("1")], new Set(["1", "9"]))).toBe("Each mandatory requirement still open is an undecided gate, listed on the gates row.");
  });
});
