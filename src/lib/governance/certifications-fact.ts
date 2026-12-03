import type { Db } from "@/lib/domain/db";
import { fact_certifications, facts_registry } from "@/lib/domain/schema";
import { setFromFacts, setFromList, type CertificationSet } from "./certification-set";
import { DEFAULT_CERTIFICATIONS } from "./certifications";
import { companyName, effectiveFacts, REGISTRY_SUBJECT, rowsFor, subjectOfRfp, type FactCompany, type FactRow, type FactSubject } from "@/lib/facts/resolve";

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
 * D-602: a company reads only its own rows, never TSI's. A standard it has no row for is not on file for
 * it, so a claim of it is flagged for a person, never blocked. The old one-line list counts only while no
 * company has a per-standard fact.
 */
export function certificationSetOf(registry: readonly FactRow[], certifications: readonly CertificationRow[], company: FactCompany | null = null): CertificationSet {
  const byId = new Map(registry.map((r) => [r.fact_id, r] as const));
  const kept = certifications.filter((c) => byId.has(c.fact_id));
  if (kept.length) {
    const holder = company ?? "TSI";
    const own = kept.filter((c) => c.company === holder).map((c) => ({ ...c, value_text: byId.get(c.fact_id)!.value_text }));
    return setFromFacts(own, company ? companyName(company) : undefined);
  }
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

/** The set the check reads for the subject, from the database: its company's own set and words (D-547, D-602). */
export function readCertificationSet(db: Db, subject: FactSubject = REGISTRY_SUBJECT): CertificationSet {
  return certificationSetOf(rowsFor(db, db.select().from(facts_registry).all(), subject), readCertificationRows(db), subject.company);
}

/** D-596: the set an RFP's answers are read against, for every check on an answer (approve, a change, a best guess). */
export const certificationsForRfp = (db: Db, rfp_id: string | null | undefined): CertificationSet => readCertificationSet(db, subjectOfRfp(db, rfp_id));
