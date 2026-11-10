import { describe, expect, it } from "vitest";
import { sameWords, savedFirstParts } from "./saved-first-parts";

describe("savedFirstParts (D-430)", () => {
  it("strikes and adds whole words, so a changed number reads as one word each way", () => {
    const parts = savedFirstParts("TSI has 4,900 employees.", "TSI has 5,100 employees. Access is reviewed.");
    expect(parts.filter((p) => p.kind === "del").map((p) => p.text.trim())).toEqual(["4,900"]);
    expect(parts.filter((p) => p.kind === "add").map((p) => p.text.trim()).join(" ")).toContain("5,100");
    expect(parts.map((p) => (p.kind === "del" ? "" : p.text)).join("")).toBe("TSI has 5,100 employees. Access is reviewed.");
  });

  it("reads every word as added when nothing was opened", () => {
    expect(savedFirstParts("", "New words.")).toEqual([{ kind: "add", text: "New words." }]);
  });

  it("treats words that differ only in spacing as the same", () => {
    expect(sameWords("One  two\nthree", "One two three")).toBe(true);
    expect(sameWords("One two", "One three")).toBe(false);
  });
});
