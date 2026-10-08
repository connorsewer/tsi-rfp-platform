import { describe, expect, it } from "vitest";
import { declineWords } from "./starts";

describe("declineWords", () => {
  it("says why drafting stopped and when it last tried", () => {
    const at = "2026-10-06T15:00:00Z";
    expect(declineWords({ requirement_id: "q", reason: "", reason_code: "no_relevant_source", at })).toMatch(/^Drafting found no library entry that matches this question, so nothing was written\. Last tried \w{3}, Oct \d+\.$/);
    expect(declineWords({ requirement_id: "q", reason: "The entries describe ARM, not DebtNext.", reason_code: "insufficient", at })).toMatch(/stopped: “The entries describe ARM, not DebtNext\.” Last tried/);
  });
});
