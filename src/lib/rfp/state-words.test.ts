import { describe, expect, it } from "vitest";
import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { closedHow, labelInSentence, rfpIs } from "./state-words";

describe("where an RFP stands, in words", () => {
  it("says every lifecycle state in the stage bar's words, never the enum", () => {
    for (const s of RFP_LIFECYCLE_STATE) expect(rfpIs(s)).not.toMatch(/_|closed \w+ closed/);
    expect(rfpIs("lost_closed")).toBe("closed (lost)");
    expect(rfpIs("no_pursue_closed")).toBe("closed (not pursued)");
    expect(rfpIs("drafting")).toBe("in Draft");
    expect(rfpIs("decision_pending")).toBe("in Triage");
    expect(rfpIs("pursue_approved")).toBe("in Plan & assign");
    expect(rfpIs("awaiting_outcome")).toBe("submitted and waiting on the outcome");
  });

  it("names a closed RFP's outcome, and nothing for an open one", () => {
    expect(closedHow("won_closed")).toBe("Won");
    expect(closedHow("drafting")).toBeNull();
  });

  it("sets a label inside a sentence without lowercasing a name", () => {
    expect(labelInSentence("white_glove")).toBe("white glove");
    expect(labelInSentence("TSI_CANADA")).toBe("TSI Canada");
    expect(labelInSentence("DEBTNEXT")).toBe("DebtNext");
  });
});
