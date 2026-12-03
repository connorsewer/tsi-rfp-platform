import { standardOf, STANDARDS, standardByKey, type CertificationStatus, type Standard } from "./standards";

/**
 * D-553. Where TSI stands on each standard, as the certification check reads it. Pure. Built from
 * one fact per standard (`certifications-fact.ts`), or, until those are seeded, from the old one-line
 * list. A standard with no entry falls back to the catalogue's safe default (M3), or to "unknown".
 */

export interface StandardPosition {
  key: string;
  status: CertificationStatus;
  /** "4.0" for PCI DSS 4.0; null when no version is held. */
  version: string | null;
  /** The fact that says so; null for the old list and for a default. */
  fact_id: string | null;
  /** The words the fact or list item uses, for rules that read more than the status (a PCI level). */
  text: string;
}

export interface CertificationSet {
  positions: ReadonlyMap<string, StandardPosition>;
  /** D-602: the company this set is for, by name ("TSI Canada"), when it is not TSI's own (U.S.) set. */
  of?: string;
}

/** The position on a standard: its fact's, else the catalogue's safe default, else undefined (nobody said). */
export function positionOf(set: CertificationSet, key: string): StandardPosition | undefined {
  const own = set.positions.get(key);
  if (own) return own;
  const dflt = standardByKey(key)?.default_status;
  return dflt ? { key, status: dflt, version: null, fact_id: null, text: "" } : undefined;
}

/** A standard with its version: "PCI DSS 3.2.1", "NIST CSF v1.1". The same reading the version check uses (D-051). */
export const VERSIONED = /\b(PCI(?:[\s-]+DSS)?|NIST[\s-]+CSF)[\s-]+(?:v(?:ersion)?\s?)?(\d+(?:\.\d+)*)\b/gi;
const ALIGNED = /\balign(?:ed|ment)\b/i;
const NOT_HELD = /\bnot\s+held\b/i;

/** A standard's position from the words of one list item ("PCI DSS 4.0", "ISO 27001 aligned (not certified)"). */
export function positionFromWords(standard: Standard, words: string, fact_id: string | null): StandardPosition {
  let status: CertificationStatus = NOT_HELD.test(words) ? "not_held" : ALIGNED.test(words) ? "aligned" : "held";
  // The old list cannot make a standard with a safe default "held": only its own fact can (M3).
  if (standard.default_status && status === "held") status = standard.default_status;
  const version = standard.versioned ? ([...words.matchAll(VERSIONED)].find((m) => standardOf(m[1])?.key === standard.key)?.[2] ?? null) : null;
  return { key: standard.key, status, version, fact_id, text: words.trim() };
}

/** The old one-line list ("SOC 2 Type II, FISMA, NIST CSF 2.0, PCI DSS 4.0, HIPAA; ISO 27001 aligned (not certified)"). */
export function setFromList(text: string, fact_id: string | null = null): CertificationSet {
  const positions = new Map<string, StandardPosition>();
  for (const item of text.split(/[,;]/)) {
    for (const s of STANDARDS) {
      if (positions.has(s.key) || !new RegExp(`\\b(?:${s.mention})\\b`, "i").test(item)) continue;
      positions.set(s.key, positionFromWords(s, item, fact_id));
    }
  }
  return { positions };
}

export interface CertificationFactInput {
  fact_id: string;
  standard: string;
  status: CertificationStatus;
  version: string | null;
  value_text: string;
}

/** One fact per standard. A row naming a standard outside the catalogue is kept under its own key. */
export function setFromFacts(rows: readonly CertificationFactInput[], of?: string): CertificationSet {
  const positions = new Map<string, StandardPosition>();
  for (const r of rows) positions.set(r.standard, { key: r.standard, status: r.status, version: r.version, fact_id: r.fact_id, text: r.value_text });
  return of ? { positions, of } : { positions };
}

/** The standard a mention names, with TSI's position on it. */
export function positionForMention(set: CertificationSet, mention: string): { standard: Standard; position: StandardPosition | undefined } | null {
  const standard = standardOf(mention);
  return standard ? { standard, position: positionOf(set, standard.key) } : null;
}
