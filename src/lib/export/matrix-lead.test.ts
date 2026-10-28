import { describe, expect, it } from "vitest";
import { placeLead } from "./matrix-lead";

describe("the matrix's lead", () => {
  it("says a row has no place in the response, not no answer, which is Draft's word for a question's text", () => {
    expect(placeLead(1)).toBe("1 row has no place in the response yet");
    expect(placeLead(3)).toBe("3 rows have no place in the response yet");
    expect(placeLead(0)).toBe("Every included row has a place in the response");
  });
});
