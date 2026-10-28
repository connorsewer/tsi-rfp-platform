import { describe, expect, it } from "vitest";
import { dueWords } from "./leadership-view";

describe("the Due list's words", () => {
  it("says late with the header's word, whole", () => {
    expect(dueWords(-6)).toBe("Late 6 days");
    expect(dueWords(-1)).toBe("Late 1 day");
    expect(dueWords(0)).toBe("Today");
    expect(dueWords(4)).toBe("In 4 days");
  });
});
