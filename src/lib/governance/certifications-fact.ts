import type { Db } from "@/lib/domain/db";
import { fact_certifications, facts_registry } from "@/lib/domain/schema";
import { setFromFacts, setFromList, type CertificationSet } from "./certification-set";
import { DEFAULT_CERTIFICATIONS } from "./certifications";
import { fieldsFromWords } from "@/lib/facts/certification";
import { COMPANY_VALUE, companyName, effectiveFacts, keepsOwnCertifications, REGISTRY_SUBJECT, rowsFor, subjectOfRfp, type FactCompany, type FactRow, type FactSubject } from "@/lib/facts/resolve";

/**
 * The one place that says what the certification check reads (D-553). One fact per standard once
 * they are seeded (`scripts/seed-certification-facts.ts`); until then the old one-line list fact; with
 * neither, the list as code ships it. Every check, link, wording rule and approval read takes its
 * set from here.
 */

/** The old one-line list's name. Kept only to read it until the per-standard facts are seeded. */
export const CERTIFICATIONS_LABEL = "Certifications";

/** Pure: the old one-line list fact in force among `rows`, the overlay's when there is one (D-009). */
export function certificationsFact<R extends FactRow>(rows: readonly R[]): R | undefined {
  // effectiveFacts hands back one of the rows given, so the row keeps its own type.
  return effectiveFacts([...rows]).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact as R | undefined;
}

export type CertificationRow = Pick<typeof fact_certifications.$inferSelect, "fact_id" | "company" | "standard" | "status" | "version">;

/**
 * Pure: the set `company` reads (null is TSI, the U.S. set), from the registry and every company's
 * per-standard rows. A per-standard row whose registry fact is gone (deleted) counts for nothing, and its
 * standard falls back to the catalogue's safe default.
 * D-602: a company that keeps its own set (TSI Canada) reads only its own rows, never TSI's rows, TSI's
 * old list or the shipped defaults; before any per-standard fact exists, only its own words on the old list. A standard it has no row for is not in its set, so a claim of it is flagged for a
 * person, never blocked. Any other company reads TSI's rows, as before. `registry` is as the company reads it
 * (`rowsFor`): a word value of its own with no row of its own still counts, its status read from the words.
 */
export function certificationSetOf(registry: readonly FactRow[], certifications: readonly CertificationRow[], company: FactCompany | null = null): CertificationSet {
  const byId = new Map(registry.map((r) => [r.fact_id, r] as const));
  const kept = certifications.filter((c) => byId.has(c.fact_id));
  const text = (c: CertificationRow) => ({ ...c, value_text: byId.get(c.fact_id)!.value_text });
  if (keepsOwnCertifications(company)) {
    const list = certificationsFact(registry);
    const of = companyName(company);
    if (!kept.length) return list?.source === `${COMPANY_VALUE}${company}` ? { ...setFromList(list.value_text, list.fact_id), of } : setFromFacts([], of);
    const own = kept.filter((c) => c.company === company);
    const words = kept.filter((c) => c.company === "TSI" && !own.some((o) => o.fact_id === c.fact_id) && byId.get(c.fact_id)!.source === `${COMPANY_VALUE}${company}`);
    const fromWords = words.map((c) => ({ ...c, company, ...fieldsFromWords({ ...c, valid_through: null }, byId.get(c.fact_id)!.value_text) }));
    return setFromFacts([...own, ...fromWords].map(text), of);
  }
  // Once any company keeps a per-standard fact, TSI reads only its own rows: a standard only TSI Canada has is not in TSI's set.
  if (kept.length) return setFromFacts(kept.filter((c) => c.company === "TSI").map(text));
  const list = certificationsFact(registry);
  return list ? setFromList(list.value_text, list.fact_id) : DEFAULT_CERTIFICATIONS;
}

/** Every company's per-standard rows. */
export function readCertificationRows(db: Db): CertificationRow[] {
  return db
    .select({ fact_id: fact_certifications.fact_id, company: fact_certifications.company, standard: fact_certifications.standard, status: fact_certifications.status, version: fact_certifications.version })
    .from(fact_certifications)
    .all();
}

/** The set the check reads for the subject, from the database: its company's own set and words (D-547, D-602). A read with no RFP (a Library add or link of an untagged answer) is TSI's. */
export function readCertificationSet(db: Db, subject: FactSubject = REGISTRY_SUBJECT): CertificationSet {
  return certificationSetOf(rowsFor(db, db.select().from(facts_registry).all(), subject), readCertificationRows(db), subject.company);
}

/** D-596: the set an RFP's answers are read against, for every check on an answer (approve, a change, a best guess). */
export const certificationsForRfp = (db: Db, rfp_id: string | null | undefined): CertificationSet => readCertificationSet(db, subjectOfRfp(db, rfp_id));
