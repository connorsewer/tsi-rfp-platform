import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Entity } from "@/lib/domain/enums";
import { fact_certifications, fact_values, facts_registry } from "@/lib/domain/schema";
import { VERSIONED } from "@/lib/governance/certification-set";
import { standardByKey, standardOf, type CertificationStatus, type Standard } from "@/lib/governance/standards";
import { certificationExtras, certificationNote, type CertificationFields, type CertificationShown, type CompanyCertificationShown } from "./certification-text";

export { certificationProblem, certificationText, type CertificationFields } from "./certification-text";

/**
 * D-553. One fact per certification. The status, version and valid-through day are the source; the
 * fact's value is the sentence people read, written from them on every write (M1), so the check and
 * the words never disagree. `stewardship.ts`'s acts call these inside their own writes, so a
 * certification fact changes through one act and one Undo, whichever page or Ask starts it.
 */

export type CertificationRowValue = CertificationFields & { standard: string };

/** D-602: whose position a row is. "TSI" is the U.S. set; a company that keeps its own set has its own rows. */
const rowOf = (fact_id: string, company: Entity) => and(eq(fact_certifications.fact_id, fact_id), eq(fact_certifications.company, company));

export const certificationOf = (db: Db, fact_id: string, company: Entity = "TSI"): CertificationRowValue | undefined =>
  db.select({ standard: fact_certifications.standard, status: fact_certifications.status, version: fact_certifications.version, valid_through: fact_certifications.valid_through }).from(fact_certifications).where(rowOf(fact_id, company)).get();

/** A catalogue standard, or another ISO standard by its number. */
export const standardFor = (key: string): Standard | null => standardByKey(key) ?? standardOf(key.replace(/^iso_/, "ISO "));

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

/** Writes the fields for `fact_id` and the company (TSI's by default), in the caller's write. */
export function writeCertification(db: Db, fact_id: string, row: CertificationRowValue, company: Entity = "TSI"): void {
  const updated_at = new Date().toISOString();
  db.insert(fact_certifications)
    .values({ fact_id, company, ...row, updated_at })
    .onConflictDoUpdate({ target: [fact_certifications.fact_id, fact_certifications.company], set: { status: row.status, version: row.version, valid_through: row.valid_through, updated_at } })
    .run();
}

/** D-602: the standard a certification fact is about, from any company's position on it; undefined for any other fact. */
export const standardOfFact = (db: Db, fact_id: string): string | undefined =>
  db.select({ standard: fact_certifications.standard }).from(fact_certifications).where(eq(fact_certifications.fact_id, fact_id)).get()?.standard;

/** D-602: the words TSI's registry row keeps for a standard only another company has a position on. */
export const NOT_IN_US_SET = "Not in the TSI U.S. set.";

/** D-602: takes a company's position off a certification fact, in the caller's write. */
export const removeCertification = (db: Db, fact_id: string, company: Entity): void => void db.delete(fact_certifications).where(rowOf(fact_id, company)).run();

/** The certification fact already kept for `standard`, if any. Every company's position on it is a row of that one fact. */
export const factForStandard = (db: Db, standard: string): string | undefined =>
  db.select({ fact_id: fact_certifications.fact_id }).from(fact_certifications).innerJoin(facts_registry, eq(facts_registry.fact_id, fact_certifications.fact_id)).where(eq(fact_certifications.standard, standard)).get()?.fact_id;

/** D-553. Every certification fact as the Facts page shows it, by fact id: TSI's (U.S.) position. */
export function certificationsShown(db: Db): Map<string, CertificationShown> {
  const rows = db
    .select({ fact_id: fact_certifications.fact_id, standard: fact_certifications.standard, status: fact_certifications.status, version: fact_certifications.version, valid_through: fact_certifications.valid_through, value_text: facts_registry.value_text, label: facts_registry.label })
    .from(fact_certifications)
    .innerJoin(facts_registry, eq(facts_registry.fact_id, fact_certifications.fact_id))
    .where(eq(fact_certifications.company, "TSI"))
    .all();
  return new Map(rows.map((r) => [r.fact_id, shownOf(r)] as const));
}

const shownOf = (r: { standard: string; label: string; value_text: string } & CertificationFields): CertificationShown => {
  const s = standardFor(r.standard) ?? { name: r.label, versioned: false };
  const f: CertificationFields = { status: r.status, version: r.version, valid_through: r.valid_through };
  return { standard: r.standard, name: s.name, versioned: !!s.versioned, ...f, extras: certificationExtras(s, f, r.value_text), note: certificationNote(s, f, r.value_text) };
};

/** D-602. A company's own certification positions (TSI Canada), by fact id, with its words and who set them. */
export function companyCertificationsShown(db: Db, company: Entity): Map<string, CompanyCertificationShown> {
  const rows = db
    .select({ fact_id: fact_certifications.fact_id, standard: fact_certifications.standard, status: fact_certifications.status, version: fact_certifications.version, valid_through: fact_certifications.valid_through, label: facts_registry.label, value_text: fact_values.value_text, set_by: fact_values.set_by, set_at: fact_values.set_at, source: fact_values.reason })
    .from(fact_certifications)
    .innerJoin(facts_registry, eq(facts_registry.fact_id, fact_certifications.fact_id))
    .innerJoin(fact_values, and(eq(fact_values.fact_id, fact_certifications.fact_id), eq(fact_values.scope, "entity"), eq(fact_values.scope_id, company)))
    .where(eq(fact_certifications.company, company))
    .all();
  return new Map(rows.map((r) => [r.fact_id, { ...shownOf(r), set_by: r.set_by, set_at: r.set_at, source: r.source }] as const));
}

/** D-602. Whether the registry keeps any certification fact, in any set: the old one-line list is retired once it does. */
export const hasCertificationFacts = (db: Db): boolean => !!db.select({ id: fact_certifications.fact_id }).from(fact_certifications).get();

/**
 * D-602. The certification facts a reader's set has no position on: every certification fact but the ones
 * `set` has a row on (or, for a company's own set, a value of its own). TSI's readers never see a fact only
 * TSI Canada has, and TSI Canada's never borrow TSI's position (Code MUST, Design MUST 2).
 */
export function certificationFactsOutside(db: Db, set: Entity): Set<string> {
  const rows = db.select({ fact_id: fact_certifications.fact_id, company: fact_certifications.company }).from(fact_certifications).all();
  const inSet = new Set(rows.filter((r) => r.company === set).map((r) => r.fact_id));
  if (set !== "TSI")
    for (const v of db.select({ fact_id: fact_values.fact_id }).from(fact_values).where(and(eq(fact_values.scope, "entity"), eq(fact_values.scope_id, set))).all()) inSet.add(v.fact_id);
  return new Set(rows.map((r) => r.fact_id).filter((id) => !inSet.has(id)));
}

/** D-602. Every certification fact's standard, whichever company has a position on it, by fact id. */
export function certificationStandards(db: Db): Map<string, string> {
  return new Map(db.select({ fact_id: fact_certifications.fact_id, standard: fact_certifications.standard }).from(fact_certifications).all().map((r) => [r.fact_id, r.standard] as const));
}

