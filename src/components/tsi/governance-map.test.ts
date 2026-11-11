import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EXTRACTED_FIELD_STATUS, GATE_FINAL_DISPOSITION, GATE_SYSTEM_CLASSIFICATION, NUMBER_CHECK_VERDICT, TRUST_STATUS } from "@/lib/domain/enums";
import { ConfidenceMeter } from "./confidence-meter";
import { countVerdicts, encode, encodeFlag, flagLine, flagLines, plainDetail, rollupName, type GovDomain } from "@/lib/tsi/governance-map";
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

  it("draws blocked as the filled slab beside other counts too (D-198)", () => {
    const html = renderToStaticMarkup(createElement(VerdictRollup, { blocked: 1, contradicts: 1 }));
    expect(html).toContain("bg-gov-blocked ");
    expect(html).not.toContain("bg-gov-blocked/10");
  });
});

describe("plainDetail", () => {
  it("says who decides and whether a figure is signed off, without record ids", () => {
    expect(plainDetail('"HITRUST certified" may not be asserted (D3, Budish (Compliance)). Leave it out.')).toBe('"HITRUST certified" may not be asserted (set by Budish, Compliance). Leave it out.');
    expect(
      plainDetail('"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.'),
    ).toBe('"4,900 employees" is not what the facts registry says for Company headcount: the facts registry says 10,000+ (pending sign-off). It replaces the registry’s older figure, 4,900.');
    expect(plainDetail('"25 years" matches Years in business: registry says 25 (registry).')).toBe('"25 years" matches Years in business: the facts registry says 25.');
  });

  it("says a library entry's trust status in words, never the stored value", () => {
    expect(plainDetail("Not approved: imported_unreviewed. MFA policy")).toBe("Unreviewed: MFA policy");
    expect(plainDetail("Approved (approved_with_conditions): MFA policy")).toBe("Approved with conditions: MFA policy");
    expect(plainDetail("stale: MFA policy is not usable as a source until someone re-approves it.")).toBe("Stale: MFA policy is not usable as a source until someone re-approves it.");
    expect(plainDetail("Note: nothing to change.")).toBe("Note: nothing to change.");
  });
});

describe("plainDetail insider words", () => {
  it("says the wording rule and the certifications list in words anyone follows", () => {
    expect(plainDetail('"HIPAA certified" is flagged. There is no HIPAA certification; the allowed phrasing is "HIPAA compliant".')).toBe('"HIPAA certified" is flagged. There is no HIPAA certification; say "HIPAA compliant".');
    expect(plainDetail("The certifications row does not name this PCI level.")).toBe("TSI's certifications list does not name this PCI level.");
    expect(plainDetail("There is no allowed phrasing: HITRUST is not held.")).toBe("HITRUST is not held.");
  });
});

describe("flagLines", () => {
  it("folds library entries of one status into one line with the titles underneath", () => {
    const unreviewed = (t: string) => ({ kind: "trust_status", verdict: "amber", detail: `Not approved: imported_unreviewed. ${t}` });
    const lines = flagLines([{ kind: "promise_expansion", verdict: "amber", detail: "Check it." }, unreviewed("A?"), unreviewed("B?")]);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toEqual({ chip: encode("trust", "imported_unreviewed"), text: "2 library entries, not yet reviewed by TSI:", items: ["A?", "B?"] });
    expect(flagLines([unreviewed("A?")])).toEqual([{ chip: encode("trust", "imported_unreviewed"), text: "Library entry \u201cA?\u201d, not yet reviewed by TSI." }]);
  });
});

describe("flagLine", () => {
  it("gives a trust check its entry's own chip and says what the chip doesn't", () => {
    expect(flagLine({ kind: "trust_status", verdict: "red", detail: "stale: MFA policy is not usable as a source until someone re-approves it." })).toEqual({
      chip: { family: "unverified", label: "Stale", icon: "rotate-ccw-clock" },
      text: "MFA policy is not usable as a source until someone re-approves it.",
    });
    expect(flagLine({ kind: "trust_status", verdict: "amber", detail: "Not approved: imported_unreviewed. Do you encrypt data at rest?" })).toEqual({
      chip: encode("trust", "imported_unreviewed"),
      text: "Library entry \u201cDo you encrypt data at rest?\u201d, not yet reviewed by TSI.",
      entry: "Do you encrypt data at rest?",
    });
  });

  it("gives a contradicted figure the registry's figure without repeating the chip", () => {
    expect(
      flagLine({ kind: "number_check", verdict: "red", detail: '"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.' }),
    ).toEqual({
      chip: encodeFlag({ kind: "number_check", verdict: "red" }),
      text: 'The answer says "4,900 employees". Company headcount in the facts registry is 10,000+ (pending sign-off). The old figure was 4,900.',
    });
    expect(flagLine({ kind: "number_check", verdict: "red", detail: '"20 years" is not what the registry says for Years in business: registry says 25 (registry).' }).text).toBe('The answer says "20 years". Years in business in the facts registry is 25.');
    expect(flagLine({ kind: "number_check", verdict: "amber", detail: '"99.99%" is not in the registry yet: someone has to verify this number.' }).text).toBe('"99.99%" needs someone at TSI to check it.');
  });

  it("says a blocked claim cannot go in an answer and who set that", () => {
    expect(flagLine({ kind: "d3_certification", verdict: "blocked", detail: '"HITRUST certified" may not be asserted (D3, Budish (Compliance)). TSI doesn\'t hold HITRUST. Leave it out.' })).toEqual({
      chip: encodeFlag({ kind: "d3_certification", verdict: "blocked" }),
      text: '"HITRUST certified" cannot go in an answer (set by Budish, Compliance). TSI doesn\'t hold HITRUST. Leave it out.',
    });
  });
});

/**
 * DESIGN.md Color: the four governance hues mark evidence and governance verdicts, and form errors through FormError.
 * Workflow state, schedule, outcome, ownership, policy and failures never wear them. A file outside this list that
 * names a `gov-` token is a new use to justify here or to make neutral.
 */
const VERDICT_RENDERERS: Record<string, string> = {
  "components/tsi/governance-chip.tsx": "the chip itself",
  "components/tsi/verdict-rollup.tsx": "verdict counts",
  "components/tsi/form-error.tsx": "the one non-verdict use: errors, with the icon",
  "components/tsi/rich-text-editor.tsx": "a heading that would come back as words (D-425): an error line under it, drawn as FormError draws one",
  "lib/tsi/governance-map.ts": "verdict to family",
  "components/extract/requirements-view.tsx": "gate classifications and conflicting extractions",
  "components/extract/file-lists.tsx": "a confirmed requirements list, and kinds the two reads differ on (D-196)",
  "components/extract/scanned-words.tsx": "words the engine doubted and every number read from a scanned page: unverified until a person checks them against the page (step 4)",
  "components/extract/pdf-page.tsx": "passages whose kind the two reads differ on (D-196)",
  "components/write/answer-body.tsx": "claim marks in an answer",
  "components/write/best-guess.tsx": "a best guess's blanks: unverified until an expert fills them (D-423)",
  "components/review-link/marked-answer.tsx": "claim marks in the answer an expert checks",
  "components/review-link/checked-statements.tsx": "an expert's Yes, No or Change on each statement (D-338)",
  "components/write/answer-acts.tsx": "the contradicted claims an approval overrides",
  "components/write/facts-registry.tsx": "number-check verdicts",
  "components/write/library-used.tsx": "a cited entry changed since it was cited",
  "components/write/same-question-line.tsx": "two answers to one question disagree",
  "components/write/sme-questions.tsx": "an expert's reply checked against the library",
  "components/write/expert-thread.tsx": "an expert's reply checked against the library",
  "components/submission/compliance-matrix.tsx": "requirement compliance verdicts",
  "components/insights/library-view.tsx": "trust status counts",
  "app/rfps/[rfp_id]/drafting/page.tsx": "a cited library entry changed or was archived",
  // Owned by other threads; their audit items are routed to them.
  "components/write/document-view.tsx": "claim marks in the margin",
  "components/export/changes-review.tsx": "redline verdicts (Ask)",
  "components/write/saved-first-notice.tsx": "the amber \"moved on\" box, as Draft › Changes draws it (D-430)",
};

function tsSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsSources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("governance hues", () => {
  it("appear only in verdict renderers and FormError", () => {
    const src = join(process.cwd(), "src");
    const users = tsSources(src)
      .filter((file) => /\bgov-/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(src.length + 1).split("\\").join("/"));
    expect(users.filter((f) => !(f in VERDICT_RENDERERS))).toEqual([]);
  });
});
