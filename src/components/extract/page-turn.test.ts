import { describe, expect, it } from "vitest";
import { pageFrom } from "./page-turn";

describe("pageFrom (D-367)", () => {
  it("goes to the page typed", () => expect(pageFrom("7", 40)).toBe(7));
  it("keeps the page between 1 and the last page", () => {
    expect(pageFrom("99", 40)).toBe(40);
    expect(pageFrom("0", 40)).toBe(1);
  });
  it("reads only the digits", () => expect(pageFrom(" 1 2 ", 40)).toBe(12));
  it("gives null for no number", () => expect(pageFrom("", 40)).toBeNull());
  it("has no top when the last page is not known", () => expect(pageFrom("120", null)).toBe(120));
});
