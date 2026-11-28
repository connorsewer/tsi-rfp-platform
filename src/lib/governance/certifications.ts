import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { positionOf, setFromList, VERSIONED, type CertificationSet, type StandardPosition } from "./certification-set";
import { claimPattern, claimsHolding, standardOf, STANDARDS, type Standard } from "./standards";

/**
 * WO-governance item 2. D3: the certification claims TSI may not assert, and the
 * ones a person from Compliance has to confirm (AGENTS.md rule 12 — "high-risk
 * compliance and certification claims" are human). Pure: no db, no model.
 */

/**
 * The set a caller with no database reads: the overlay's list as code ships it, with the catalogue's
 * safe defaults for HITRUST and ISO 27001. `run.ts` and the library pass the set read from Facts.
 */
export const DEFAULT_CERTIFICATIONS: CertificationSet = setFromList(demoOverlayRows().find((r) => r.fact_id === "demo-d3-certifications")!.value_text);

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
const MISSTATEMENTS: Array<{ pattern: RegExp; fix: string; standard: string; unless?: (claim: string, held: string) => boolean }> = [
  { standard: "hipaa", pattern: /\bHIPAA[\s-]+(?:certified|certification|accredited|accreditation)\b/gi, fix: 'There is no HIPAA certification; the allowed phrasing is "HIPAA compliant".' },
  { standard: "soc_2", pattern: /\bSOC[\s-]?2(?:[\s-]+Type[\s-]+(?:II|2|I|1))?[\s-]+(?:certified|certification)\b/gi, fix: 'SOC 2 is an attestation, not a certification; say "SOC 2 Type II report".' },
  { standard: "nist_csf", pattern: /\b(?:NIST(?:[\s-]+CSF)?(?:[\s-]+2\.0)?|FISMA)[\s-]+(?:certified|certification|accredited|accreditation)\b/gi, fix: 'NIST and FISMA are frameworks TSI aligns to or complies with; neither certifies.' },
  // D-085, from the cleaned 9/23 export's checklist: 25 answers still cite the retired audit standards.
  { standard: "soc_1", pattern: /\b(?:SSAE[\s-]?16|SAS[\s-]?70)\b/gi, fix: "SSAE 16 and SAS 70 were replaced by SSAE 18 in 2017; name the current SOC 1 or SOC 2 Type II report instead." },
  {
    standard: "pci_dss",
    pattern: /\bPCI(?:[\s-]+DSS)?(?:[\s-]+v?\d(?:\.\d)?)?[\s-]+Level[\s-]+([1-4])\b/gi,
    fix: "The PCI DSS fact does not name this PCI level.",
    unless: (claim, held) => new RegExp(`Level\\s*${/([1-4])$/.exec(claim)?.[1]}\\b`, "i").test(held),
  },
];

/**
 * A blocked phrase, its variants included: "HITRUST-certified", "HITRUST CSF
 * certification", "ISO/IEC 27001 certified" are all the same claim.
 */
function blockedPattern(phrase: string): RegExp {
  const parts = phrase.split(/\s+/).map((word) => {
    if (/^certified$/i.test(word)) return "certif(?:ied|ication|ications)";
    if (/^ISO$/i.test(word)) return "ISO(?:/IEC)?";
    return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`\\b${parts.join("[\\s-]+")}`, "gi");
}

/**
 * What a person reads under a blocked claim: leave it out. A standard TSI has no part in is named
 * as such, so "aligned" reads as no excuse for it.
 */
function allowedPhrasing(standard: Standard | null, position: StandardPosition | undefined): string {
  if (!standard) return "Compliance has to supply the allowed phrasing.";
  return position?.status === "not_held" ? `TSI has no ${standard.name}. Remove this mention.` : `TSI does not hold ${standard.name}. Remove this claim.`;
}

const ALIGNED = /\balign(?:ed|ment)\b/i;
/** "aligned" softens a mention only when it sits right beside it: "aligned with ISO 27001", "ISO 27001 aligned". */
const alignedBeside = (sentence: string, at: number, length: number) => ALIGNED.test(sentence.slice(Math.max(0, at - 30), at + length + 20));

/** Sentences, so "aligned" only excuses the mention it sits next to. */
const sentences = (text: string) => [...text.matchAll(/[^.!?\n]+(?:[.!?](?=\s|$)|$)?/g)].map((m) => ({ text: m[0], start: m.index }));

/** The standard a policy phrase is about ("HITRUST certified" is HITRUST). */
const standardInPhrase = (phrase: string) => STANDARDS.find((s) => new RegExp(`\\b(?:${s.mention})\\b`, "i").test(phrase)) ?? null;

/** Spreads a fact id onto a flag only when there is one, so a flag from the defaults carries none. */
const withFact = (flag: GovernanceFlag, position: StandardPosition | undefined): GovernanceFlag => (position?.fact_id ? { ...flag, fact_id: position.fact_id } : flag);

/**
 * D-553. Every certification claim in `text`, read against TSI's position on each standard. Pure.
 * - A standard TSI does not hold, or is only aligned to: a claim of holding it is blocked; "aligned"
 *   right beside the mention is amber (allowed, better left out). HITRUST and ISO 27001 start there.
 * - A held standard claimed the wrong way ("HIPAA certified", "SOC 2 certification"): amber.
 * - A standard Facts says nothing about: amber, Compliance confirms it.
 * - A version other than the one held: amber (D-051).
 * "Blocked" is a flag a person reads, never a stop on the bid (D-545).
 */
export function certificationCheck(text: string, held: CertificationSet = DEFAULT_CERTIFICATIONS): GovernanceFlag[] {
  const flags: GovernanceFlag[] = [];
  const taken: Array<[number, number]> = [];
  const overlaps = (at: number, length: number) => taken.some(([a, b]) => at < b && at + length > a);
  const block = (claim: string, at: number, standard: Standard | null, position: StandardPosition | undefined) => {
    if (overlaps(at, claim.length)) return;
    taken.push([at, at + claim.length]);
    flags.push(withFact({ kind: "d3_certification", verdict: "blocked", claim_text: claim, detail: `"${claim}" may not be asserted (D3, ${COMPLIANCE_APPROVER}). ${allowedPhrasing(standard, position)}` }, position));
  };
  // "aligned" is allowed but best left out, so it is amber rather than blocked.
  const aligned = (claim: string, at: number, standard: Standard, position: StandardPosition | undefined) => {
    if (overlaps(at, claim.length)) return;
    taken.push([at, at + claim.length]);
    flags.push(withFact({ kind: "d3_certification", verdict: "amber", claim_text: claim, detail: `"${standard.name} aligned" is allowed, but TSI does not hold ${standard.name} and it is better left out (D3, ${COMPLIANCE_APPROVER}).` }, position));
  };

  const notHeld = STANDARDS.map((standard) => ({ standard, position: positionOf(held, standard.key) })).filter(({ position }) => position && position.status !== "held");
  for (const { text: sentence, start } of sentences(text)) {
    for (const { standard, position } of notHeld) {
      // "aligned" excuses only a standard TSI is aligned to. One TSI has no part in is blocked however it is worded.
      const mayAlign = position?.status === "aligned";
      for (const hit of sentence.matchAll(claimPattern(standard))) {
        if (mayAlign && !claimsHolding(standard, hit[0]) && alignedBeside(sentence, hit.index, hit[0].length)) aligned(hit[0], start + hit.index, standard, position);
        else block(hit[0], start + hit.index, standard, position);
      }
    }
    // The governed list still counts for anything it names that TSI does not hold.
    for (const phrase of policy.governance.blocked_certification_claims.value) {
      const standard = standardInPhrase(phrase);
      const position = standard ? positionOf(held, standard.key) : undefined;
      if (position?.status === "held") continue;
      for (const hit of sentence.matchAll(blockedPattern(phrase))) block(hit[0], start + hit.index, standard, position);
    }
  }

  for (const { pattern, fix, unless, standard } of MISSTATEMENTS) {
    const position = positionOf(held, standard);
    for (const hit of text.matchAll(pattern)) {
      const claim = hit[0];
      if (unless?.(claim, position?.text ?? "")) continue;
      if (overlaps(hit.index, claim.length)) continue;
      taken.push([hit.index, hit.index + claim.length]);
      flags.push(withFact({ kind: "d3_certification", verdict: "amber", claim_text: claim, detail: `certification claim needs Compliance confirmation: "${claim}". ${fix} ${COMPLIANCE_APPROVER} confirms it before this goes out.` }, position));
    }
  }

  const seen = new Set(flags.map((f) => f.claim_text.toLowerCase()));
  for (const hit of text.matchAll(NAMED_STANDARDS)) {
    const claim = hit[0];
    const key = claim.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // Facts is the only list that counts: a standard with a position there is known.
    const standard = standardOf(claim);
    if (standard && positionOf(held, standard.key)) continue;
    flags.push({
      kind: "d3_certification",
      verdict: "amber",
      claim_text: claim,
      detail: `certification claim needs Compliance confirmation: "${claim}" is not on the certifications list in Facts. ${COMPLIANCE_APPROVER} confirms it before this goes out.`,
    });
  }

  flags.push(...versionCheck(text, held));
  return flags;
}

/**
 * D-051. A standard cited at a version other than the one TSI holds ("PCI DSS 3.2" when the fact
 * says 4.0). Amber: the text may be history, and a person decides.
 */
export function versionCheck(text: string, held: CertificationSet = DEFAULT_CERTIFICATIONS): GovernanceFlag[] {
  const flags: GovernanceFlag[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(VERSIONED)) {
    const standard = standardOf(m[1]);
    const position = standard ? positionOf(held, standard.key) : undefined;
    const current = position?.version;
    if (!standard || !current || m[2] === current || m[2].startsWith(`${current}.`) || seen.has(`${standard.key} ${m[2]}`)) continue;
    seen.add(`${standard.key} ${m[2]}`);
    flags.push(
      withFact({ kind: "d3_certification", verdict: "amber", claim_text: m[0], detail: `"${m[0]}" is not the version TSI holds: ${standard.name} ${current}. Update it, or confirm the older version is meant.` }, position),
    );
  }
  return flags;
}
