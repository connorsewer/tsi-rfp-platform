import { describe, expect, it } from "vitest";
import { policyEntries } from "@/config/policy";
import { formatPolicyValue, policyView, settingName, thresholdBand } from "./policy-view";

describe("policy view", () => {
  it("names every value in words and marks it pending with its approvers", () => {
    const rows = policyView(policyEntries());
    expect(rows.length).toBe(policyEntries().length);
    for (const r of rows) {
      expect(r.setting).not.toMatch(/_/);
      // D-255: no value is named by its mechanism, and each says what it changes and where.
      expect(r.setting).not.toMatch(/\b(line|accept)\b/i);
      expect(r.effect).toMatch(/\.$/);
      expect(r.used_on.length).toBeGreaterThan(0);
      expect(r.approvers.length).toBeGreaterThan(0);
    }
    const sla = rows.find((r) => r.path === "decision.decision_sla_hours");
    expect(sla).toMatchObject({ group: "decision", setting: "Time to make a bid decision", value: "48 hours", status: "pending_approval", approvers: ["Nikki Parker", "CRO"] });
    expect(sla?.used_on).toContain("Triage");
  });

  it("gives each value its unit, and lists read as a count", () => {
    expect(formatPolicyValue("tiers.white_glove_min_annual_value_usd", 1_000_000).value).toBe("$1,000,000");
    expect(formatPolicyValue("drafting.source_support_min", 0.8).value).toBe("0.80");
    expect(formatPolicyValue("sme.review_link_expiry_days", 14).value).toBe("14 days");
    expect(formatPolicyValue("sme.default_question_due_days", 3).value).toBe("3 working days");
    expect(formatPolicyValue("governance.number_check_mode", "flag").value).toBe("Flag");
    expect(formatPolicyValue("governance.number_check_mode", "reject").value).toBe("Flag");
    expect(formatPolicyValue("spend.system_reserve_share", 0.25).value).toBe("25%");
    const claims = formatPolicyValue("governance.blocked_certification_claims", ["HITRUST certified", "ISO 27001 certified"]);
    expect(claims).toEqual({ value: "2 claims", items: ["HITRUST certified", "ISO 27001 certified"] });
    expect(formatPolicyValue("decision.dimension_weights", { eligibility: 1, attractiveness: 1 })).toEqual({ value: "2 weights", items: ["Eligibility: 1.00", "Attractiveness: 1.00"] });
    expect(formatPolicyValue("spend.ceilings_usd", { openai: 10, anthropic: 100 }).value).toBe("OpenAI $10 · Anthropic $100");
  });

  it("reads a threshold as a band around the code's proposal, the number kept for Details", () => {
    // Higher is stricter: Signet acts on its own less.
    expect(thresholdBand("library.fold_accept", 0.85, 0.85)).toBe("Standard (85%)");
    expect(thresholdBand("library.fold_accept", 0.95, 0.85)).toBe("Strict (95%)");
    expect(thresholdBand("library.fold_accept", 0.6, 0.85)).toBe("Loose (60%)");
    // Lower is stricter: more is flagged for a person.
    expect(thresholdBand("library.facts_red_min", 0.7, 0.85)).toBe("Strict (70%)");
    expect(thresholdBand("library.facts_red_min", 0.82, 0.85)).toBe("Standard (82%)");
    // Not a worded threshold: no band.
    expect(thresholdBand("spend.system_reserve_share", 0.25, 0.25)).toBeNull();
    const row = policyView(policyEntries()).find((r) => r.path === "drafting.source_support_min");
    expect(row).toMatchObject({ value: "Standard (80%)", raw_line: "0.80" });
    const sla = policyView(policyEntries()).find((r) => r.path === "decision.decision_sla_hours");
    expect(sla?.raw_line).toBeNull();
    expect(row?.used_on_links).toEqual({});
    expect(policyView(policyEntries()).find((r) => r.path === "library.review_due_window_days")?.used_on_links).toEqual({ Today: "/today" });
  });

  it("falls back to the path in words", () => {
    expect(settingName("drafting.some_new_threshold")).toBe("Some new threshold");
  });
});
