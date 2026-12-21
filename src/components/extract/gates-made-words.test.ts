import { describe, expect, it } from "vitest";
import { gatesMadeWords } from "./requirement-edit";

// D-578: Make a gate is one press; what the dialog said before, the toast says once after.
describe("gatesMadeWords", () => {
  it("one gate: the server's sentence", () => {
    expect(gatesMadeWords(1, "#351 is a gate now, waiting on a decision.", 0, 0)).toBe("#351 is a gate now, waiting on a decision.");
  });
  it("a mix: counts the new gates and says how many were gates already", () => {
    expect(gatesMadeWords(2, "x", 1, 0)).toBe("2 gates made. 1 was already a gate.");
    expect(gatesMadeWords(2, "x", 3, 0)).toBe("2 gates made. 3 were already gates.");
  });
  it("a reopened gate stays reopened after Undo, and says so", () => {
    expect(gatesMadeWords(3, "x", 0, 0, 1)).toBe("3 gates made. 1 reopened gate stays reopened after Undo.");
  });
  it("boilerplate stays boilerplate, said once", () => {
    expect(gatesMadeWords(1, "#9 is a gate now, waiting on a decision.", 0, 1)).toBe("#9 is a gate now, waiting on a decision. It stays Boilerplate: a review, with no draft.");
    expect(gatesMadeWords(3, "x", 0, 1)).toBe("3 gates made. 1 stays Boilerplate: a review, with no draft.");
  });
});
