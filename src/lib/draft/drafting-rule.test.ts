import { describe, expect, it } from "vitest";
import { DEFAULT_CERTIFICATIONS, certificationCheck } from "@/lib/governance/certifications";
import { APPLICATION, applicationSentences, draftingRuleLines, HARD_FACTS, hasHardFact } from "./drafting-rule";

describe("the drafting rule (D-595)", () => {
  it("names the hard facts a buyer could hold TSI to, beyond figures (review M2)", () => {
    const lines = draftingRuleLines(DEFAULT_CERTIFICATIONS).join("\n");
    for (const f of ["service levels", "turnaround", "offshore", "subcontractors", "insurance", "systems, tools and products by name"]) expect(lines).toContain(f);
    expect(HARD_FACTS.length).toBeGreaterThan(8);
    expect(lines).toContain("support_class application");
  });

  it("teaches the certification wording the check accepts, from Facts", () => {
    const lines = draftingRuleLines(DEFAULT_CERTIFICATIONS);
    const hitrust = lines.find((l) => l.startsWith("HITRUST:"))!;
    expect(hitrust).toContain('"TSI aligns with HITRUST"');
    // The wording it teaches passes the check; the wording it forbids is blocked.
    expect(certificationCheck("TSI aligns with HITRUST and holds a SOC 2 Type II report.", DEFAULT_CERTIFICATIONS).filter((f) => f.verdict === "blocked")).toEqual([]);
    expect(certificationCheck("Our program is supported by ISO 27001-aligned controls.", DEFAULT_CERTIFICATIONS)).toEqual([]);
    // A standard Facts say TSI holds is named as held, with no aligned line.
    const held = draftingRuleLines({ positions: new Map([["hitrust", { key: "hitrust", status: "held" as const, version: null, fact_id: "f-hitrust", text: "HITRUST" }]]) });
    expect(held.some((l) => l.startsWith("HITRUST:"))).toBe(false);
    expect(held.join("\n")).toMatch(/TSI holds: .*HITRUST/);
  });

  it("finds the sentences the drafter marked as application, and loses one a person rewrote", () => {
    const claims = [
      { claim_text: "TSI will apply this process to every account the client places.", support_class: APPLICATION },
      { claim_text: "TSI answers 92% of calls in 30 seconds.", support_class: "direct_source" },
    ];
    const sentences = ["TSI will apply this process to every account the client places.", "TSI answers 92% of calls in 30 seconds.", "TSI will staff 40 agents."];
    expect([...applicationSentences(sentences, claims)]).toEqual([sentences[0]]);
    expect(applicationSentences(["Accounts are worked monthly."], claims).size).toBe(0);
  });

  it("never takes the drafter's word for a sentence that says more than its claim, or names a figure (builder review)", () => {
    const claims = [{ claim_text: "TSI will support the client.", support_class: APPLICATION }];
    expect(applicationSentences(["TSI will support the client."], claims).size).toBe(1);
    expect(applicationSentences(["TSI will support the client with dedicated agents offshore in Manila."], claims).size).toBe(0);
    for (const text of ["TSI will staff 40 agents for the client.", "TSI will answer the client within 24 hours.", "TSI will charge a 2% fee.", "TSI will start by March 1.", "TSI will start in March.", "TSI will report to the client weekly.", "TSI will run the work under HITRUST.", "TSI will staff forty agents for the client.", "TSI will assign a dozen staff.", "TSI will apply this process to every account the client places within 24 hours at a 2% fee."]) {
      expect(hasHardFact(text), text).toBe(true);
      expect(applicationSentences([text], [{ claim_text: text, support_class: APPLICATION }]).size, text).toBe(0);
    }
    expect(hasHardFact("TSI will work each account the client places with the same care.")).toBe(false);
    const superset = "TSI will apply this process to every account the client places and report on each one.";
    expect(applicationSentences([superset], [{ claim_text: "TSI will apply this process to every account the client places.", support_class: APPLICATION }]).size).toBe(0);
  });
});
