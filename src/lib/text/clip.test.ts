import { describe, expect, it } from "vitest";
import { clipAtWord } from "./clip";

describe("clipAtWord", () => {
  it("leaves short text alone", () => expect(clipAtWord("A short line.", 40)).toBe("A short line."));
  it("ends on a whole word", () => expect(clipAtWord("TSI answers every call within thirty seconds", 30)).toBe("TSI answers every call within"));
  it("cuts a single long word where it must", () => expect(clipAtWord("x".repeat(50), 20)).toBe("x".repeat(20)));
});
