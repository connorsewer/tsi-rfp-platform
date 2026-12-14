import { describe, expect, it } from "vitest";
import { actorName, FORMER_COLLEAGUE, FORMER_PREFIX, isErased } from "./people";

describe("an erased person", () => {
  it("reads as a former colleague by actor id, and their row by its placeholder with no email", () => {
    expect(actorName(`${FORMER_PREFIX}ab12`)).toBe(FORMER_COLLEAGUE);
    expect(isErased({ name: `${FORMER_COLLEAGUE} ab12`, email: null })).toBe(true);
    expect(isErased({ name: `${FORMER_COLLEAGUE} ab12`, email: "a@tsi.example" })).toBe(false);
    expect(isErased({ name: FORMER_COLLEAGUE, email: null })).toBe(false);
  });
});

describe("who a record names (D-613)", () => {
  it("names Signet for its own ids, and keeps an agent's id", () => {
    expect(actorName("retrieve.importDocuments")).toBe("Signet");
    expect(actorName("retrieve.demoteUnledgeredTrust")).toBe("Signet");
    expect(actorName("extract.placeSet")).toBe("Signet");
    expect(actorName("agent.bid-assistant")).toBe("agent.bid-assistant");
    expect(actorName("lead.writer")).toBe("Lead Writer");
  });
});
