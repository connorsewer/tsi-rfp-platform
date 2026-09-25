import { describe, expect, it } from "vitest";
import { refList } from "./submission";

describe("refList (end-to-end run: '2. Key dates' four times)", () => {
  it("names a repeated section once with its count", () => {
    expect(refList(["2. Key dates", "2. Key dates", "4.1", "2. Key dates", "4.2"])).toBe("2. Key dates (3), 4.1, 4.2");
    expect(refList(["a", "b", "c", "d", "e", "f"])).toBe("a, b, c, d, e and 1 more");
  });
});
