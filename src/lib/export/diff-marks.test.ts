import { describe, expect, it } from "vitest";
import { markedParts } from "./diff-marks";

describe("a redline's light marks (D-277)", () => {
  it("reads **bold** as bold words, not asterisks, on both sides of a change", () => {
    const parts = markedParts([
      { kind: "same", text: "coding they can **trust" },
      { kind: "add", text: ", claim by claim" },
      { kind: "same", text: "**." },
    ]);
    expect(parts.map((p) => p.text).join("")).toBe("coding they can trust, claim by claim.");
    expect(parts).toEqual([
      { kind: "same", text: "coding they can ", bold: false, italic: false },
      { kind: "same", text: "trust", bold: true, italic: false },
      { kind: "add", text: ", claim by claim", bold: true, italic: false },
      { kind: "same", text: ".", bold: false, italic: false },
    ]);
  });

  it("marks removed words as the old text had them, and leaves a lone asterisk as a word", () => {
    const parts = markedParts([
      { kind: "same", text: "Rates " },
      { kind: "del", text: "*may* vary" },
      { kind: "add", text: "are fixed" },
      { kind: "same", text: " * see note" },
    ]);
    expect(parts.find((p) => p.text === "may")).toMatchObject({ kind: "del", italic: true });
    expect(parts.map((p) => p.text).join("")).toBe("Rates may varyare fixed * see note");
  });
});
