import { describe, expect, it } from "vitest";
import { askOn } from "./flag";

describe("the Ask flag", () => {
  it("is off unless ASK=on, and stays off until CSP is enforced", () => {
    expect(askOn(undefined, "enforce")).toBe(false);
    expect(askOn("on", undefined)).toBe(false);
    expect(askOn("on", "report")).toBe(false);
    expect(askOn("true", "enforce")).toBe(false);
    expect(askOn("on", "enforce")).toBe(true);
  });
});
