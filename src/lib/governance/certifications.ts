import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { RUN_TOKEN } from "@/lib/text/rich";
import { positionOf, setFromList, VERSIONED, type CertificationSet, type StandardPosition } from "./certification-set";
import { claimPattern, claimsHolding, mentionIsClaim, saysHeld, standardOf, STANDARDS, type Standard } from "./standards";

/**
 * WO-governance item 2. D3: the certification claims TSI may not assert, and the
 * ones a person from Compliance has to confirm (rules.ts rule 12 — "high-risk
 * compliance and certification claims" are human). Pure: no db, no model.
 */

/**
 * The set a caller with no database reads: the overlay's list as code ships it, with the catalogue's
 * safe defaults for HITRUST and ISO 27001. `run.ts` and the library pass the set read from Facts.
 */
export const DEFAULT_CERTIFICATIONS: CertificationSet = setFromList(demoOverlayRows().find((r) => r.fact_id === "demo-d3-certifications")!.value_text);

/** Who confirms a claim, as the policy names them when the check runs (rules.ts rule 9). */
const approver = () => policy.governance.blocked_certification_claims.approver;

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
 * What a person reads under a blocked claim: the wording Signet accepts instead (D-596). TSI may say it is aligned with
 * any standard it does not hold, then name the controls it does hold.
 */
function allowedPhrasing(standard: Standard | null): string {
  if (!standard) return "Say what TSI holds instead.";
  return `TSI does not hold ${standard.name}. Say "TSI aligns with ${standard.name}" and name the controls TSI holds.`;
}

/**
 * D-596. Alignment counts only when it is about this mention: "aligns with [NIST and] HITRUST", "in alignment with the
 * HITRUST CSF", "HITRUST-aligned", "ISO 27001-aligned controls", "supported by HITRUST controls". An "aligned" about
 * another standard, or further off in the sentence, never excuses a mention.
 */
const ALIGNED_BEFORE = /\b(?:align(?:s|ed|ing)?|alignment)\s+(?:with|to)\s+(?:the\s+)?(?:[A-Za-z0-9/.:-]+(?:\s+[A-Za-z0-9/.:-]+){0,3}(?:\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+)(?:the\s+)?){0,6}$/i;
/** One standard in a list, a few words long ("SOC 2 Type II"), and what joins two of them (", ", ", and ", " or "). */
const ITEM = String.raw`[A-Za-z0-9/.:-]+(?:\s+[A-Za-z0-9/.:-]+){0,3}`;
const JOIN = String.raw`(?:\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+)`;
/** "supported by [SOC 1, SOC 2 Type II, ] ISO 27001 [, PCI DSS and SSAE 18] controls": the mention may sit anywhere in the list. */
const SUPPORTED_BEFORE = new RegExp(String.raw`\bsupported\s+by\s+(?:the\s+|our\s+|its\s+)?(?:${ITEM}${JOIN}(?:the\s+)?){0,6}$`, "i");
const CONTROLS_AFTER = new RegExp(String.raw`^(?::\d{4})?(?:[\s-]+aligned)?(?:${JOIN}${ITEM}){0,6}[\s-]+controls\b`, "i");
const ALIGNED_AFTER = /^[\s-]+aligned\b/i;
/** Words right before a mention that say TSI holds it: "certified to HITRUST", "holds ISO 27001", "accredited by". */
const HELD_WORDS = "certified|certification|accredited|accreditation|validated|validation|holds?|held|achieved|attained|earned|awarded";
const holdingBefore = (words: string) => new RegExp(String.raw`\b(?:${words})\s+(?:(?:to|by|in|with|for|under|the|a|an|its|our)\s+)*$`, "i");
const HOLDING_BEFORE = holdingBefore(`${HELD_WORDS}|compliant`);
/** The same without "compliant", for a law: "compliant with HIPAA" claims no certificate (D-622). */
const HELD_BEFORE = holdingBefore(HELD_WORDS);

const alignedAbout = (sentence: string, at: number, length: number): boolean => {
  const before = sentence.slice(0, at);
  const after = sentence.slice(at + length);
  if (HOLDING_BEFORE.test(before)) return false;
  return ALIGNED_BEFORE.test(before) || ALIGNED_AFTER.test(after) || (SUPPORTED_BEFORE.test(before) && CONTROLS_AFTER.test(after));
};

/**
 * D-607. The words as the checks read them, the same length as the text so every match points at the writer's own
 * words: Markdown marks and dashes of every kind are read as spaces and hyphens, "ISO-IEC" as "ISO/IEC", and a Roman
 * SOC number ("SOC II") as its digit, a word style's marks (D-653) as spaces. Without it "**HITRUST** certified" and "ISO-IEC 27001 certified" passed.
 */
export function claimWords(text: string): string {
  return text
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[*_`]/g, " ")
    .replace(RUN_TOKEN, (m) => " ".repeat(m.length))
    .replace(/\bISO-IEC\b/gi, (m) => `${m.slice(0, 3)}/${m.slice(4)}`)
    .replace(/\b(SOC[\s-]?)(III|II|I)\b/gi, (_m, soc: string, roman: string) => `${soc}${roman.length}`.padEnd(soc.length + roman.length, " "));
}

/** A word that says TSI holds something. "Compliant" is left out: "aligned to ISO 27001 and HIPAA compliant" is true. */
const HOLDING_WORD = /\b(?:certified|certification|certifications|certificate|accredited|accreditation)\b/gi;

/** Words that, just before a holding word, say TSI does not hold it: "not certified", "without certification". */
const NOT_HELD = /\b(?:not|no|never|without|nor|lacks?|isn't|is\s*n't|doesn't|does\s*n't)\b/i;
/**
 * Words that say it is still to come: "working toward certification", "certification is in progress".
 * Past forms ("has achieved certification", "obtained", "pursued") are not here: they say TSI holds it.
 */
const PENDING = /\b(?:toward|towards|pursue|pursuing|pursuit|seek|seeking|working|plans?|planned|planning|intends?|aims?|progress|pending|underway|future|obtain|obtaining|achieve|achieving)\b/i;
/** Words that say it belongs to people or to another credential, not to TSI: "certified staff", "CISSP certifications". */
const NOT_TSI = /\b(?:staff|analysts?|personnel|employees?|collectors?|agents?|members?|people|professionals?|auditors?|individuals?|engineers?|specialists?|managers?|technicians?|cissp|cisa|cism|cpa|pmp|ccsp|cipp|insurance)\b/i;

/** "certified by its auditors": a person after "by" or "from" is who certified TSI, not who holds it, so it is left out. */
const withoutCertifier = (after: string) => after.replace(/\b(?:by|from)\b.*$/i, "");

/** The few words before and after a holding word, where "not", "toward" or "staff" changes what it says. */
const around = (sentence: string, at: number, length: number) => ({
  before: sentence.slice(0, at).split(/\s+/).filter(Boolean).slice(-4).join(" "),
  after: sentence.slice(at + length).split(/\s+/).filter(Boolean).slice(0, 3).join(" "),
});

/**
 * D-607. Does the sentence say TSI holds something no held standard owns? ("aligned to ISO 27001 and independently
 * certified", "In alignment with ISO 27001, TSI is certified".) Then "aligned" excuses no mention in it.
 * A holding word says so only when all of these are true:
 * - no held standard owns it, a few words before ("PCI DSS 4.0 certification") or just after ("certified to PCI DSS");
 * - it is not negated in the four words before ("not certified", "does not hold ISO 27001 certification");
 * - it is not still to come ("working toward certification", "certification is in progress");
 * - it is not about people or another credential ("certified staff", "analysts hold CISSP certifications").
 */
function claimsInSentence(sentence: string, held: CertificationSet): boolean {
  const mentions = STANDARDS.filter((s) => positionOf(held, s.key)?.status === "held").map((s) => s.mention).join("|");
  const heldBefore = mentions ? new RegExp(String.raw`\b(?:${mentions})\b(?:[\s,-]+[\w./:]+){0,4}[\s,-]+$`, "i") : null;
  const heldAfter = mentions ? new RegExp(String.raw`^(?:[\s-]+(?:to|by|under|in|for|with|the|a|an))*[\s-]+(?:${mentions})\b`, "i") : null;
  return [...sentence.matchAll(HOLDING_WORD)].some((w) => {
    const at = w.index;
    if (heldBefore?.test(sentence.slice(0, at)) || heldAfter?.test(sentence.slice(at + w[0].length))) return false;
    const { before, after } = around(sentence, at, w[0].length);
    return !NOT_HELD.test(before) && !PENDING.test(before) && !PENDING.test(after) && !NOT_TSI.test(before) && !NOT_TSI.test(withoutCertifier(after));
  });
}

/** Sentences, so a mention is read with the words around it and no further. A point inside a number ("PCI DSS 4.0") ends none. */
const sentences = (text: string) => [...text.matchAll(/(?:[^.!?\n]|[.!?](?![\s]|$))+(?:[.!?](?=\s|$))?/g)].map((m) => ({ text: m[0], start: m.index }));

/** The standard a policy phrase is about ("HITRUST certified" is HITRUST). */
const standardInPhrase = (phrase: string) => STANDARDS.find((s) => new RegExp(`\\b(?:${s.mention})\\b`, "i").test(phrase)) ?? null;

/** Spreads a fact id onto a flag only when there is one, so a flag from the defaults carries none. */
const withFact = (flag: GovernanceFlag, position: StandardPosition | undefined): GovernanceFlag => (position?.fact_id ? { ...flag, fact_id: position.fact_id } : flag);

/**
 * D-553. Every certification claim in `text`, read against TSI's position on each standard in Facts. Pure.
 * - A standard TSI does not hold, or is only aligned to: a claim of holding it is blocked. Saying TSI aligns with it,
 *   about that mention, is allowed and raises no flag (D-596: "aligned" is always allowed, HITRUST included,
 *   followed by the controls TSI holds). A bare mention of a law (HIPAA, FISMA) is not a claim (D-622).
 * - A held standard claimed the wrong way ("HIPAA certified", "SOC 2 certification"): amber.
 * - A standard Facts says nothing about: amber, Compliance confirms it.
 * - A version other than the one held: amber (D-051).
 * "Blocked" is a flag a person reads, never a stop on the bid (D-545).
 */
export function certificationCheck(writer: string, held: CertificationSet): GovernanceFlag[] {
  const text = claimWords(writer);
  const said = (at: number, length: number) => writer.slice(at, at + length);
  const flags: GovernanceFlag[] = [];
  const taken: Array<[number, number]> = [];
  const overlaps = (at: number, length: number) => taken.some(([a, b]) => at < b && at + length > a);
  const block = (read: string, at: number, standard: Standard | null, position: StandardPosition | undefined) => {
    if (overlaps(at, read.length)) return;
    taken.push([at, at + read.length]);
    const claim = said(at, read.length);
    flags.push(withFact({ kind: "d3_certification", verdict: "blocked", claim_text: claim, detail: `"${claim}" may not be asserted (D3, ${approver()}). ${allowedPhrasing(standard)}` }, position));
  };
  // An allowed "aligned" raises no flag. It is taken, so no later rule reads the same words as a claim.
  const aligned = (claim: string, at: number) => {
    if (!overlaps(at, claim.length)) taken.push([at, at + claim.length]);
  };

  const notHeld = STANDARDS.map((standard) => ({ standard, position: positionOf(held, standard.key) })).filter(({ position }) => position && position.status !== "held");
  for (const { text: sentence, start } of sentences(text)) {
    const claimed = claimsInSentence(sentence, held);
    for (const { standard, position } of notHeld) {
      for (const hit of sentence.matchAll(claimPattern(standard))) {
        if (!claimed && !claimsHolding(standard, hit[0]) && alignedAbout(sentence, hit.index, hit[0].length)) aligned(hit[0], start + hit.index);
        else if (!mentionIsClaim(standard) && !claimed && !saysHeld(standard, hit[0]) && !(standard.law ? HELD_BEFORE : HOLDING_BEFORE).test(sentence.slice(0, hit.index))) aligned(hit[0], start + hit.index);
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
      if (unless?.(hit[0], position?.text ?? "")) continue;
      if (overlaps(hit.index, hit[0].length)) continue;
      taken.push([hit.index, hit.index + hit[0].length]);
      const claim = said(hit.index, hit[0].length);
      flags.push(withFact({ kind: "d3_certification", verdict: "amber", claim_text: claim, detail: `certification claim needs Compliance confirmation: "${claim}". ${fix} ${approver()} confirms it before this goes out.` }, position));
    }
  }

  const seen = new Set(flags.map((f) => f.claim_text.toLowerCase()));
  for (const hit of text.matchAll(NAMED_STANDARDS)) {
    const claim = said(hit.index, hit[0].length);
    const key = claim.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // Facts is the only list that counts: a standard with a position there is known.
    const standard = standardOf(hit[0]);
    if (standard && positionOf(held, standard.key)) continue;
    flags.push({
      kind: "d3_certification",
      verdict: "amber",
      claim_text: claim,
      detail: held.of
        ? `certification claim needs Compliance confirmation: ${held.of} has no "${claim}" in Facts. Add it to ${held.of}'s certifications in Facts, or ${approver()} confirms it before this goes out.`
        : `certification claim needs Compliance confirmation: "${claim}" is not on the certifications list in Facts. ${approver()} confirms it before this goes out.`,
    });
  }

  flags.push(...versionCheck(writer, held));
  return flags;
}

/**
 * D-596. What the drafter is told about each standard Facts name, in the words the check accepts: the most generous
 * true wording. A held standard is named as held; one TSI does not hold is answered with "TSI aligns with" and the
 * controls TSI holds, never "certified". HITRUST and ISO 27001 always have a line, from their safe default.
 */
export function certificationWording(held: CertificationSet): string[] {
  const positions = STANDARDS.map((standard) => ({ standard, position: positionOf(held, standard.key) })).filter((p): p is { standard: Standard; position: StandardPosition } => !!p.position);
  const holds = positions.filter((p) => p.position.status === "held").map((p) => (p.position.version ? `${p.standard.name} ${p.position.version}` : p.standard.name));
  const controls = holds.length ? holds.join(", ") : "the controls the retrieved sources name";
  const lines = [
    `Certifications, from TSI's facts. TSI holds: ${holds.length ? holds.join(", ") : "none listed"}. Name a held standard as held (\"TSI holds a SOC 2 Type II report\"); SOC 2 is a report, never a certification.`,
  ];
  for (const { standard, position } of positions) {
    if (position.status === "held") continue;
    lines.push(
      `${standard.name}: TSI does not hold it. Where the requirement asks about it, say TSI aligns with ${standard.name} (\"TSI aligns with ${standard.name}\", \"supported by ${standard.name}-aligned controls\") and then name the controls TSI holds (${controls}). Never write that TSI is ${standard.name} certified, validated, accredited or compliant.`,
    );
  }
  return lines;
}

/**
 * D-051. A standard cited at a version other than the one TSI holds ("PCI DSS 3.2" when the fact
 * says 4.0). Amber: the text may be history, and a person decides.
 */
export function versionCheck(text: string, held: CertificationSet): GovernanceFlag[] {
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
