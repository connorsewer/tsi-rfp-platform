import { describe, expect, it } from "vitest";
import { placeLead } from "./matrix-lead";

describe("the matrix's lead", () => {
  it("says a row is not in the response, not that it has no answer, which is Draft's word for a question's text", () => {
    expect(placeLead(1)).toBe("1 row is not in the response yet");
    expect(placeLead(3)).toBe("3 rows are not in the response yet");
    expect(placeLead(0)).toBe("Every included row is in the response");
  });
});
