import { describe, expect, it } from "vitest";
import { policyEntries } from "@/config/policy";
import { formatPolicyValue, policyView, settingName } from "./policy-view";

describe("policy view", () => {
  it("names every value in words and marks it pending with its approvers", () => {
    const rows = policyView(policyEntries());
    expect(rows.length).toBe(policyEntries().length);
    for (const r of rows) {
      expect(r.setting).not.toMatch(/_/);
      expect(r.approvers.length).toBeGreaterThan(0);
    }
    const sla = rows.find((r) => r.path === "decision.decision_sla_hours");
    expect(sla).toMatchObject({ group: "decision", setting: "Decision SLA", value: "48 hours", status: "pending_approval", approvers: ["Nikki Parker", "CRO"] });
    expect(sla?.used_on).toContain("Triage");
  });

  it("gives each value its unit, and lists read as a count", () => {
    expect(formatPolicyValue("tiers.white_glove_min_annual_value_usd", 1_000_000).value).toBe("$1,000,000");
    expect(formatPolicyValue("drafting.source_support_min", 0.8).value).toBe("0.80");
    expect(formatPolicyValue("sme.review_link_expiry_days", 14).value).toBe("14 days");
    expect(formatPolicyValue("governance.number_check_mode", "flag").value).toBe("Flag");
    const claims = formatPolicyValue("governance.blocked_certification_claims", ["HITRUST certified", "ISO 27001 certified"]);
    expect(claims).toEqual({ value: "2 claims", items: ["HITRUST certified", "ISO 27001 certified"] });
    expect(formatPolicyValue("decision.dimension_weights", { eligibility: 1, attractiveness: 1 })).toEqual({ value: "2 weights", items: ["Eligibility: 1.00", "Attractiveness: 1.00"] });
    expect(formatPolicyValue("spend.ceilings_usd", { openai: 10, anthropic: 100 }).value).toBe("OpenAI $10 · Anthropic $100");
  });

  it("falls back to the path in words", () => {
    expect(settingName("drafting.some_new_threshold")).toBe("Some new threshold");
  });
});
