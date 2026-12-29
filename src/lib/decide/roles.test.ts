import { describe, expect, it } from "vitest";
import { roleLabel } from "./roles";

describe("roleLabel", () => {
  it("D-650: with the team features off, an expert's plan role reads as the writer's", () => {
    expect(roleLabel("sme_pricing")).toBe("Pricing expert");
    expect(roleLabel("sme_pricing", false)).toBe("Proposal writer");
    expect(roleLabel("sme_infosec", false)).toBe("Proposal writer");
    expect(roleLabel("rfp_lead", false)).toBe("RFP lead");
  });
});
