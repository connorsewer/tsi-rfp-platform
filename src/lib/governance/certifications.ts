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

/**
 * Certifications and authorizations that need Compliance to confirm they are current. Any one the
 * registry's certifications row doesn't name is amber (D-050 added FedRAMP, StateRAMP, TX-RAMP,
 * CMMC, CJIS, SOC 1 and 3, and every ISO standard but 27001, which has its own rule).
 */
const NAMED_STANDARDS = /\b(SOC\s?[123]|PCI(?:\s+DSS)?|HIPAA|FISMA|NIST(?:\s+CSF)?|FedRAMP|StateRAMP|TX-?RAMP|CMMC|CJIS|ISO(?:\/IEC)?[\s-]*(?!27001\b)\d{4,5})\b/gi;

/**
 * Held standards claimed the wrong way (D-050). Nobody is "HIPAA certified" or "NIST certified",
 * SOC 2 is an attestation, and a PCI level has to be the one TSI holds. Amber: Compliance reads it.
 */
const MISSTATEMENTS: Array<{ pattern: RegExp; fix: string; unless?: (claim: string, row: string) => boolean }> = [
  { pattern: /\bHIPAA[\s-]+(?:certified|certification|accredited|accreditation)\b/gi, fix: 'There is no HIPAA certification; the allowed phrasing is "HIPAA compliant".' },
  { pattern: /\bSOC[\s-]?2(?:[\s-]+Type[\s-]+(?:II|2|I|1))?[\s-]+(?:certified|certification)\b/gi, fix: 'SOC 2 is an attestation, not a certification; say "SOC 2 Type II report".' },
  { pattern: /\b(?:NIST(?:[\s-]+CSF)?(?:[\s-]+2\.0)?|FISMA)[\s-]+(?:certified|certification|accredited|accreditation)\b/gi, fix: 'NIST and FISMA are frameworks TSI aligns to or complies with; neither certifies.' },
  // D-085, from the cleaned 9/23 export's checklist: 25 answers still cite the retired audit standards.
  { pattern: /\b(?:SSAE[\s-]?16|SAS[\s-]?70)\b/gi, fix: "SSAE 16 and SAS 70 were replaced by SSAE 18 in 2017; name the current SOC 1 or SOC 2 Type II report instead." },
  {
    pattern: /\bPCI(?:[\s-]+DSS)?(?:[\s-]+v?\d(?:\.\d)?)?[\s-]+Level[\s-]+([1-4])\b/gi,
    fix: "The certifications row does not name this PCI level.",
    unless: (claim, row) => new RegExp(`Level\\s*${/([1-4])$/.exec(claim)?.[1]}\\b`, "i").test(row),
  },
];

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

/**
 * Connor, 2026-09-24: TSI holds neither HITRUST nor ISO 27001 (certification is under way). Each
 * may be called "aligned" and nothing more, and even that is best left out.
 */
function allowedPhrasing(phrase: string): string {
  if (/hitrust/i.test(phrase)) return 'HITRUST is not held. The most an answer may say is "HITRUST aligned", and it is better left out.';
  if (/iso/i.test(phrase)) return 'ISO 27001 is not held. The most an answer may say is "ISO 27001 aligned", and it is better left out.';
  return "Compliance has to supply the allowed phrasing.";
}

/** Any HITRUST token, spelled "Hi Trust" or "H-I-T-R-U-S-T" too, with the words that usually ride along ("CSF r2 validated"). */
const HITRUST = /\bH[\s-]?I[\s-]?T[\s-]?R[\s-]?U[\s-]?S[\s-]?T\b(?:[\s-]+(?:CSF|r2|i1|e1|validated|validation|certified|certification|assessed|assessment|status))*/gi;
/** Any ISO 27001 mention: "ISO/IEC 27001", "ISO 27001:2022", with a trailing claim word when there is one. */
const ISO_27001 = /\bISO(?:\/IEC)?[\s-]*27001(?::\d{4})?(?:[\s-]+(?:certified|certification|compliant|compliance|accredited))?/gi;
const ALIGNED = /\balign(?:ed|ment)\b/i;
/** A claim word on the mention itself is never excused by "aligned" elsewhere in the sentence (D-050). */
const ISO_CLAIM = /(?:certified|certification|compliant|compliance|accredited)$/i;
const HITRUST_CLAIM = /(?:r2|i1|e1|validated|validation|certified|certification|assessed|assessment|status)$/i;
/** "aligned" softens a mention only when it sits right beside it: "aligned with ISO 27001", "HITRUST aligned". */
const alignedBeside = (sentence: string, at: number, length: number) => ALIGNED.test(sentence.slice(Math.max(0, at - 30), at + length + 20));

/** Sentences, so "aligned" only excuses the ISO mention it sits next to. */
const sentences = (text: string) => [...text.matchAll(/[^.!?\n]+(?:[.!?](?=\s|$)|$)?/g)].map((m) => ({ text: m[0], start: m.index }));

export function certificationCheck(text: string, certifications_row: string = D3_CERTIFICATIONS): GovernanceFlag[] {
  const flags: GovernanceFlag[] = [];
  const taken: Array<[number, number]> = [];
  const block = (claim: string, at: number, phrase: string) => {
    if (taken.some(([a, b]) => at < b && at + claim.length > a)) return;
    taken.push([at, at + claim.length]);
    flags.push({
      kind: "d3_certification",
      verdict: "blocked",
      claim_text: claim,
      detail: `"${claim}" may not be asserted (D3, ${COMPLIANCE_APPROVER}). ${allowedPhrasing(phrase)}`,
    });
  };

  // "aligned" is allowed but best left out, so it is amber rather than blocked.
  const aligned = (claim: string, at: number, name: string) => {
    if (taken.some(([a, b]) => at < b && at + claim.length > a)) return;
    taken.push([at, at + claim.length]);
    flags.push({
      kind: "d3_certification",
      verdict: "amber",
      claim_text: claim,
      detail: `"${name} aligned" is allowed, but TSI does not hold ${name} and it is better left out (D3, ${COMPLIANCE_APPROVER}).`,
    });
  };

  for (const { text: sentence, start } of sentences(text)) {
    for (const hit of sentence.matchAll(HITRUST)) {
      if (!HITRUST_CLAIM.test(hit[0]) && alignedBeside(sentence, hit.index, hit[0].length)) aligned(hit[0], start + hit.index, "HITRUST");
      else block(hit[0], start + hit.index, "HITRUST");
    }
    for (const hit of sentence.matchAll(ISO_27001)) {
      if (!ISO_CLAIM.test(hit[0]) && alignedBeside(sentence, hit.index, hit[0].length)) aligned(hit[0], start + hit.index, "ISO 27001");
      else block(hit[0], start + hit.index, "ISO 27001");
    }
    // The governed list still counts for anything it names beyond the two rules above.
    for (const phrase of policy.governance.blocked_certification_claims.value) {
      for (const hit of sentence.matchAll(blockedPattern(phrase))) block(hit[0], start + hit.index, phrase);
    }
  }

  for (const { pattern, fix, unless } of MISSTATEMENTS) {
    for (const hit of text.matchAll(pattern)) {
      const claim = hit[0];
      if (unless?.(claim, certifications_row)) continue;
      if (taken.some(([a, b]) => hit.index < b && hit.index + claim.length > a)) continue;
      taken.push([hit.index, hit.index + claim.length]);
      flags.push({
        kind: "d3_certification",
        verdict: "amber",
        claim_text: claim,
        detail: `certification claim needs Compliance confirmation: "${claim}". ${fix} ${COMPLIANCE_APPROVER} confirms it before this goes out.`,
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
    // Spacing and hyphens don't count: "SOC2" and "SOC-2" are the row's "SOC 2".
    const squash = (t: string) => t.toLowerCase().replace(/[\s-]+/g, "");
    if (squash(certifications_row).includes(squash(claim))) continue;
    flags.push({
      kind: "d3_certification",
      verdict: "amber",
      claim_text: claim,
      detail: `certification claim needs Compliance confirmation: "${claim}" is not in the registry's certifications row. ${COMPLIANCE_APPROVER} confirms it before this goes out.`,
    });
  }

  flags.push(...versionCheck(text, certifications_row));
  return flags;
}

/** A standard with its version: "PCI DSS 3.2.1", "NIST CSF v1.1". */
const VERSIONED = /\b(PCI(?:[\s-]+DSS)?|NIST[\s-]+CSF)[\s-]+(?:v(?:ersion)?\s?)?(\d+(?:\.\d+)*)\b/gi;
const standardKey = (name: string) => name.toUpperCase().replace(/[\s-]+/g, " ").replace(/^PCI$/, "PCI DSS");

/**
 * D-051. A standard cited at a version other than the one the certifications row holds ("PCI DSS
 * 3.2" when the row says 4.0). Amber: the text may be history, and a person decides.
 */
export function versionCheck(text: string, certifications_row: string = D3_CERTIFICATIONS): GovernanceFlag[] {
  const held = new Map<string, string>();
  for (const m of certifications_row.matchAll(VERSIONED)) held.set(standardKey(m[1]), m[2]);
  const flags: GovernanceFlag[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(VERSIONED)) {
    const name = standardKey(m[1]);
    const current = held.get(name);
    if (!current || m[2] === current || m[2].startsWith(`${current}.`) || seen.has(`${name} ${m[2]}`)) continue;
    seen.add(`${name} ${m[2]}`);
    flags.push({
      kind: "d3_certification",
      verdict: "amber",
      claim_text: m[0],
      detail: `"${m[0]}" is not the version the certifications row holds: ${name} ${current}. Update it, or confirm the older version is meant.`,
    });
  }
  return flags;
}
