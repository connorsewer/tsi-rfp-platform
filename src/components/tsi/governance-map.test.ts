import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EXTRACTED_FIELD_STATUS, GATE_FINAL_DISPOSITION, GATE_SYSTEM_CLASSIFICATION, NUMBER_CHECK_VERDICT, TRUST_STATUS } from "@/lib/domain/enums";
import { ConfidenceMeter } from "./confidence-meter";
import { countVerdicts, encode, encodeFlag, plainDetail, rollupName, type GovDomain } from "@/lib/tsi/governance-map";
import { VerdictRollup } from "./verdict-rollup";

const FAMILIES = ["supports", "unverified", "contradicts", "blocked", "neutral"];

describe("governance map", () => {
  const cases: Array<[GovDomain, readonly string[]]> = [
    ["trust", TRUST_STATUS],
    ["gate_disposition", GATE_FINAL_DISPOSITION],
    ["gate_classification", GATE_SYSTEM_CLASSIFICATION],
    ["extracted_field", EXTRACTED_FIELD_STATUS],
    ["number_check", NUMBER_CHECK_VERDICT],
  ];
  for (const [domain, values] of cases) {
    it(`maps every ${domain} value to a family and a label a person says`, () => {
      for (const v of values) {
        const e = encode(domain, v);
        expect(FAMILIES).toContain(e.family);
        expect(e.label.length).toBeGreaterThan(0);
        expect(e.label).not.toContain("_");
      }
    });
  }

  it("uses the words in DESIGN.md", () => {
    expect(encode("trust", "imported_unreviewed").label).toBe("Unreviewed");
    expect(encode("number_check", "amber").label).toBe("Not in registry");
    expect(encode("extracted_field", "missing").family).toBe("unverified");
  });

  it("renders a D3 block as the blocked slab whatever the flag kind", () => {
    expect(encodeFlag({ kind: "d3_certification", verdict: "blocked" }).family).toBe("blocked");
  });

  it("counts flags into fixed roll-up families", () => {
    expect(countVerdicts([
      { kind: "number_check", verdict: "red" },
      { kind: "d3_certification", verdict: "blocked" },
      { kind: "trust_status", verdict: "amber" },
      { kind: "trust_status", verdict: "amber" },
    ])).toEqual({ blocked: 1, contradicts: 1, unverified: 2, supports: 0 });
  });
});

describe("ConfidenceMeter", () => {
  it("never uses a governance hue, even when low", () => {
    const html = renderToStaticMarkup(createElement(ConfidenceMeter, { value: 0.2 }));
    expect(html).toContain("Low");
    expect(html).not.toMatch(/gov-/);
  });
});

describe("VerdictRollup", () => {
  it("spells the counts out in its accessible name, in fixed order, zeros left out", () => {
    const html = renderToStaticMarkup(createElement(VerdictRollup, { supports: 6, blocked: 1, contradicts: 1, unverified: 0 }));
    expect(html).toContain('aria-label="1 blocked claim, 1 contradicted claim, 6 supported"');
    expect(rollupName({})).toBe("No flags");
  });
});

describe("plainDetail", () => {
  it("says who decides and whether a figure is signed off, without record ids", () => {
    expect(plainDetail('"HITRUST certified" may not be asserted (D3, Budish (Compliance)). Leave it out.')).toBe('"HITRUST certified" may not be asserted (set by Budish, Compliance). Leave it out.');
    expect(
      plainDetail('"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.'),
    ).toBe('"4,900 employees" is not what the facts registry says for Company headcount: the facts registry says 10,000+ (a newer figure, awaiting sign-off). It replaces the registry’s older figure, 4,900.');
    expect(plainDetail('"25 years" matches Years in business: registry says 25 (registry).')).toBe('"25 years" matches Years in business: the facts registry says 25.');
  });
});
