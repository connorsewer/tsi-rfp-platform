/**
 * D-553. What each security standard IS: its names and spellings, and what kind of thing it is. This
 * is the same for every company, so it lives in code and changes by review. Where TSI stands on each
 * one (held, aligned, not held, which version) is company data and lives in Facts, one fact per
 * standard (`certifications-fact.ts`). The certification check is this catalogue read against that set.
 */

export type CertificationStatus = "held" | "aligned" | "not_held";
export const CERTIFICATION_STATUSES: readonly CertificationStatus[] = ["held", "aligned", "not_held"];

/** The plain word on Facts for each status. */
export const STATUS_WORDS: Record<CertificationStatus, string> = { held: "Held", aligned: "Aligned", not_held: "Not held" };

export interface Standard {
  key: string;
  /** How Facts names it. */
  name: string;
  /**
   * Whole-word match for a mention of the standard in an answer, spellings included ("SOC2",
   * "SOC-2", "ISO/IEC 27001"). Matched case-insensitively.
   */
  mention: string;
  /**
   * The safe position when no fact exists for it (M3): deleting the HITRUST fact must not soften the
   * check. A person changing the fact's status still does (D-553, question D).
   */
  default_status?: Exclude<CertificationStatus, "held">;
  /**
   * A mention with the claim words that ride along ("HITRUST CSF r2 validated", "ISO 27001:2022
   * certified"), for a standard TSI does not hold. Defaults to the mention plus a general claim word.
   */
  claim?: string;
  /** The words at the end of `claim` that make it a claim of holding it, not a mention. */
  claim_word?: string;
  /** True when a version is part of the claim ("PCI DSS 4.0", "NIST CSF 2.0"). */
  versioned?: boolean;
  /** A law TSI complies with, not a certificate it can hold: "HIPAA-compliant" claims nothing (D-622). */
  law?: boolean;
}

export const STANDARDS: readonly Standard[] = [
  {
    key: "hitrust",
    name: "HITRUST",
    mention: String.raw`H[\s-]?I[\s-]?T[\s-]?R[\s-]?U[\s-]?S[\s-]?T`,
    claim: String.raw`\bH[\s-]?I[\s-]?T[\s-]?R[\s-]?U[\s-]?S[\s-]?T\b(?:[\s-]+(?:CSF|r2|i1|e1|validated|validation|certified|certification|accredited|accreditation|compliant|compliance|assessed|assessment|status))*`,
    claim_word: "(?:r2|i1|e1|validated|validation|certified|certification|accredited|accreditation|compliant|compliance|assessed|assessment|status)$",
    default_status: "not_held",
  },
  {
    key: "iso_27001",
    name: "ISO 27001",
    mention: String.raw`ISO(?:\/IEC)?[\s-]*27001`,
    claim: String.raw`\bISO(?:\/IEC)?[\s-]*27001(?::\d{4})?(?:[\s-]+(?:certified|certification|compliant|compliance|accredited))?`,
    claim_word: "(?:certified|certification|compliant|compliance|accredited)$",
    default_status: "aligned",
  },
  { key: "soc_1", name: "SOC 1", mention: String.raw`SOC\s?1` },
  { key: "soc_2", name: "SOC 2 Type II", mention: String.raw`SOC\s?2` },
  { key: "soc_3", name: "SOC 3", mention: String.raw`SOC\s?3` },
  { key: "pci_dss", name: "PCI DSS", mention: String.raw`PCI(?:\s+DSS)?`, versioned: true },
  { key: "hipaa", name: "HIPAA", mention: "HIPAA", law: true },
  { key: "fisma", name: "FISMA", mention: "FISMA", law: true },
  { key: "nist_csf", name: "NIST CSF", mention: String.raw`NIST(?:\s+CSF)?`, versioned: true },
  { key: "fedramp", name: "FedRAMP", mention: "FedRAMP" },
  { key: "stateramp", name: "StateRAMP", mention: "StateRAMP" },
  { key: "txramp", name: "TX-RAMP", mention: "TX-?RAMP" },
  { key: "cmmc", name: "CMMC", mention: "CMMC" },
  { key: "cjis", name: "CJIS", mention: "CJIS" },
];

const CLAIM_WORDS = "certified|certification|compliant|compliance|accredited|accreditation";

/** A mention of `s`, with its version and a claim word when they follow ("PCI DSS 4.0 compliant"). */
export const claimPattern = (s: Standard): RegExp => new RegExp(s.claim ?? String.raw`\b(?:${s.mention})\b${s.versioned ? String.raw`(?:[\s-]+v?\d+(?:\.\d+)*)?` : ""}(?:[\s-]+(?:${CLAIM_WORDS}))?`, "gi");
/** True when the matched words claim TSI holds it ("certified"), not only name it. */
export const claimsHolding = (s: Standard, words: string): boolean => new RegExp(s.claim_word ?? `(?:${CLAIM_WORDS})$`, "i").test(words);

/** D-622. A plain mention of a law ("applicable HIPAA") claims nothing; of any other standard it is a claim unless aligned. */
export const mentionIsClaim = (s: Standard): boolean => !s.law || !!s.default_status;
const HOLDS_LAW = /\b(?:certified|certification|accredited|accreditation|validated|validation)$/i;
/** D-622. The matched words say TSI holds `s`: a claim word, where for a law "compliant" is not one ("HIPAA-compliant"). */
export const saysHeld = (s: Standard, words: string): boolean => (s.law ? HOLDS_LAW.test(words) : claimsHolding(s, words));

const BY_KEY = new Map(STANDARDS.map((s) => [s.key, s] as const));
export const standardByKey = (key: string): Standard | undefined => BY_KEY.get(key);

/** Other ISO standards ("ISO 9001", "ISO/IEC 20000") are each their own standard, keyed by number. */
const OTHER_ISO = /^ISO(?:\/IEC)?[\s-]*(\d{4,5})$/i;

/**
 * The standard a mention names, or null. Spacing and hyphens don't count: "SOC2" and "SOC-2" are
 * "SOC 2". A bare "PCI" is PCI DSS, a bare "NIST" is NIST CSF.
 */
export function standardOf(mention: string): Standard | null {
  const text = mention.trim().replace(/[\s-]+/g, " ");
  for (const s of STANDARDS) if (new RegExp(`^(?:${s.mention})$`, "i").test(text)) return s;
  const iso = OTHER_ISO.exec(text);
  return iso ? { key: `iso_${iso[1]}`, name: `ISO ${iso[1]}`, mention: String.raw`ISO(?:\/IEC)?[\s-]*${iso[1]}` } : null;
}
