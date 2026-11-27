import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { fact_certifications, facts_registry } from "@/lib/domain/schema";
import { VERSIONED } from "@/lib/governance/certification-set";
import { standardByKey, standardOf, type CertificationStatus, type Standard } from "@/lib/governance/standards";
import { monthDayYear } from "@/lib/format/date";

/**
 * D-553. One fact per certification. The status, version and valid-through day are the source; the
 * fact's value is the sentence people read, written from them on every write (M1), so the check and
 * the words never disagree. `stewardship.ts`'s acts call these inside their own writes, so a
 * certification fact changes through one act and one Undo, whichever page or Ask starts it.
 */

export type CertificationFields = { status: CertificationStatus; version: string | null; valid_through: string | null };
export type CertificationRowValue = CertificationFields & { standard: string };

export const certificationOf = (db: Db, fact_id: string): CertificationRowValue | undefined =>
  db.select({ standard: fact_certifications.standard, status: fact_certifications.status, version: fact_certifications.version, valid_through: fact_certifications.valid_through }).from(fact_certifications).where(eq(fact_certifications.fact_id, fact_id)).get();

/** A catalogue standard, or another ISO standard by its number. */
export const standardFor = (key: string): Standard | null => standardByKey(key) ?? standardOf(key.replace(/^iso_/, "ISO "));

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Refusal in plain words, or null when the fields can be written. */
export function certificationProblem(f: Partial<CertificationFields>): string | null {
  if (f.status && !["held", "aligned", "not_held"].includes(f.status)) return "Choose Held, Aligned or Not held.";
  if (f.version && !/^\d+(?:\.\d+)*$/.test(f.version.trim())) return 'Give the version as numbers, for example "4.0".';
  if (f.valid_through && !DAY.test(f.valid_through)) return "Give the valid-through day as a date.";
  return null;
}

/**
 * The sentence the fact reads: "PCI DSS 4.0. Held.", "ISO 27001 aligned. Not certified.", "HITRUST.
 * Not held." A held report's last day follows; `note` adds words (a PCI level) and never a second status.
 */
export function certificationText(standard: Standard, f: CertificationFields, note?: string | null): string {
  const named = f.version ? `${standard.name} ${f.version}` : standard.name;
  const head = f.status === "held" ? `${named}. Held.` : f.status === "aligned" ? `${named} aligned. Not certified.` : `${named}. Not held.`;
  const through = f.status === "held" && f.valid_through ? ` Valid through ${monthDayYear(f.valid_through)}.` : "";
  const extra = note?.trim() ? ` ${note.trim().replace(/([^.!?])$/, "$1.")}` : "";
  return `${head}${through}${extra}`;
}

/**
 * A value typed as free text for a certification fact (the general change form, Ask's fact_change_value):
 * its status and version are read from the words, as the old list was, and the words stay as typed.
 */
export function fieldsFromWords(current: CertificationRowValue, words: string): CertificationFields {
  // Only an explicit status word moves the status; anything else ("No exceptions noted", "renewal under way") keeps it.
  const status: CertificationStatus = /\bnot\s+held\b/i.test(words) ? "not_held" : /\baligned\b/i.test(words) ? "aligned" : /\bheld\b/i.test(words) ? "held" : current.status;
  const standard = standardFor(current.standard);
  const version = standard?.versioned ? ([...words.matchAll(VERSIONED)].find((m) => standardOf(m[1])?.key === standard.key)?.[2] ?? current.version) : null;
  return { status, version, valid_through: current.valid_through };
}

export const sameCertification = (a: CertificationRowValue | undefined, b: CertificationRowValue | undefined): boolean =>
  !!a && !!b && a.standard === b.standard && a.status === b.status && (a.version ?? null) === (b.version ?? null) && (a.valid_through ?? null) === (b.valid_through ?? null);

/** Writes the fields for `fact_id`, in the caller's write. */
export function writeCertification(db: Db, fact_id: string, row: CertificationRowValue): void {
  const updated_at = new Date().toISOString();
  db.insert(fact_certifications)
    .values({ fact_id, ...row, updated_at })
    .onConflictDoUpdate({ target: fact_certifications.fact_id, set: { status: row.status, version: row.version, valid_through: row.valid_through, updated_at } })
    .run();
}

/** The certification fact already kept for `standard`, if any. */
export const factForStandard = (db: Db, standard: string): string | undefined =>
  db.select({ fact_id: fact_certifications.fact_id }).from(fact_certifications).innerJoin(facts_registry, eq(facts_registry.fact_id, fact_certifications.fact_id)).where(eq(fact_certifications.standard, standard)).get()?.fact_id;
