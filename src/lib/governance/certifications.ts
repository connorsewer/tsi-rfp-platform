import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { policy } from "@/config/policy";

/**
 * WO-governance item 2. D3: the certification claims TSI may not assert, and the
 * ones a person from Compliance has to confirm (AGENTS.md rule 12 — "high-risk
 * compliance and certification claims" are human). Pure: no db, no model.
 */

/** The governed list. `run.ts` passes the row out of `facts_registry`; tests pass their own. */
const D3_CERTIFICATIONS = demoOverlayRows().find((r) => r.fact_id === "demo-d3-certifications")!.value_text;

const COMPLIANCE_APPROVER = policy.governance.blocked_certification_claims.approver;

/** Certifications that are fine to hold and still need Compliance to confirm they are current. */
const NAMED_STANDARDS = /\b(SOC\s?2|PCI(?:\s+DSS)?|HIPAA|FISMA|NIST(?:\s+CSF)?)\b/gi;

/**
 * A blocked phrase, its variants included: "HITRUST-certified", "HITRUST CSF
 * certification", "ISO/IEC 27001 certified" are all the same claim.
 */
export function blockedPattern(phrase: string): RegExp {
  const parts = phrase.split(/\s+/).map((word) => {
    if (/^certified$/i.test(word)) return "certif(?:ied|ication|ications)";
    if (/^ISO$/i.test(word)) return "ISO(?:/IEC)?";
    return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`\\b${parts.join("[\\s-]+")}`, "gi");
}

/** HITRUST has no allowed phrasing; ISO 27001 may be described as aligned. */
function allowedPhrasing(phrase: string): string {
  if (/hitrust/i.test(phrase)) return "There is no allowed phrasing: HITRUST is not held and was removed from the certifications row.";
  if (/iso/i.test(phrase)) return 'The allowed phrasing is "ISO 27001 aligned".';
  return "Compliance has to supply the allowed phrasing.";
}

export function certificationCheck(text: string, certifications_row: string = D3_CERTIFICATIONS): GovernanceFlag[] {
  const flags: GovernanceFlag[] = [];

  for (const phrase of policy.governance.blocked_certification_claims.value) {
    for (const hit of text.matchAll(blockedPattern(phrase))) {
      flags.push({
        kind: "d3_certification",
        verdict: "blocked",
        claim_text: hit[0],
        detail: `"${hit[0]}" may not be asserted (D3, ${policy.governance.blocked_certification_claims.approver}). ${allowedPhrasing(phrase)}`,
      });
    }
  }

  const seen = new Set(flags.map((f) => f.claim_text.toLowerCase()));
  for (const hit of text.matchAll(NAMED_STANDARDS)) {
    const claim = hit[0];
    const key = claim.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // The registry's certifications row is the only list that counts.
    if (new RegExp(`\\b${claim.replace(/\s+/g, "\\s?")}`, "i").test(certifications_row)) continue;
    flags.push({
      kind: "d3_certification",
      verdict: "amber",
      claim_text: claim,
      detail: `certification claim needs Compliance confirmation: "${claim}" is not in the registry's certifications row. ${COMPLIANCE_APPROVER} confirms it before this goes out.`,
    });
  }

  return flags;
}
