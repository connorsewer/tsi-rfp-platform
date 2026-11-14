import { describe, expect, it } from "vitest";
import { refusalWords, WORKBOOK_NOT_FILLED } from "./source-stored";

describe("the words a refused fill brings back to Export (D-431)", () => {
  it("reads the cookie's words, and falls back to the plain notice when they are missing, broken or too long", () => {
    expect(refusalWords(encodeURIComponent("Sheet 1 D2 is inside merged cells."))).toBe("Sheet 1 D2 is inside merged cells.");
    expect(refusalWords(undefined)).toBe(WORKBOOK_NOT_FILLED);
    expect(refusalWords("%E0%A4%A")).toBe(WORKBOOK_NOT_FILLED);
    expect(refusalWords("x".repeat(601))).toBe(WORKBOOK_NOT_FILLED);
  });
});
