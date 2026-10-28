import { describe, expect, it } from "vitest";
import { registryFacts } from "./registry-facts";

const row = (kind: "verified" | "needs_verification") => ({ proof: { kind } as never, steward: { state: "current", owner: "p1" } as never });

describe("registryFacts", () => {
  it("counts the rows it is given, with one fact said as one", () => {
    expect(registryFacts([row("verified"), row("needs_verification")])).toBe("2 facts · 1 verified · 1 need verification");
    expect(registryFacts([row("verified")])).toBe("1 fact · 1 verified");
  });

  it("names its scope when an RFP shows only the facts it uses (X-9)", () => {
    expect(registryFacts([row("verified")], "used in this RFP")).toBe("1 fact used in this RFP · 1 verified");
  });
});
