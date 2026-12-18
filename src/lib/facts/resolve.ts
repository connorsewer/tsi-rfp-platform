import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { fact_values, facts_registry, rfp_opportunities } from "@/lib/domain/schema";
import type { Entity } from "@/lib/domain/enums";
import { biddingEntity, COMPANY, entityForLine } from "@/lib/rfp/entity";
import { certificationFactsOutside } from "./certification";

/**
 * D-547. The one place that says which value of a fact counts, and for what. Every check, view
 * and edit that needs a fact's value asks `factsFor` with a subject, so a fact's value for one
 * RFP, one line of business or (next) one TSI company is chosen by one rule, not by each reader.
 *
 * Registry rows: an overlay row wins over a registry row with the same label (D-009).
 * Kept values (`fact_values`, writer view W2): an RFP's value comes first, then its line of
 * business's, then the registry's, which the candidate keeps as the row it replaced.
 */

/** A registry row as the checks read it; which fields a person set in the app (D-213) does not change a verdict. */
export type FactRow = Omit<typeof facts_registry.$inferSelect, "set_in_app"> & { set_in_app?: (typeof facts_registry.$inferSelect)["set_in_app"] };

export interface FactCandidate {
  label: string;
  /** The row that counts: the overlay row when one exists for this label, or the kept value for the subject. */
  fact: FactRow;
  /** The registry row the overlay or the kept value replaced, when one did. */
  superseded: FactRow | null;
  /** D-547: the company this subject is about, when it keeps no value of its own for the fact and TSI's is read in its place. */
  borrowed_for?: FactCompany;
}

/**
 * The TSI companies that keep their own fact values (D-547). Every other company, UAS included until
 * Nikki says otherwise, reads TSI's values: the registry, and on a bid its line of business's.
 */
export const FACT_COMPANIES = ["TSI_CANADA", "DEBTNEXT", "VETVANTAGE"] as const satisfies readonly Entity[];
export type FactCompany = (typeof FACT_COMPANIES)[number];
export const isFactCompany = (v: string | null | undefined): v is FactCompany => (FACT_COMPANIES as readonly string[]).includes(v ?? "");
/** D-602 (decision A): the companies that keep their own certification set. The others read TSI's (U.S.) set. */
export const OWN_CERTIFICATION_SETS = ["TSI_CANADA"] as const satisfies readonly FactCompany[];
export type CertificationCompany = (typeof OWN_CERTIFICATION_SETS)[number];
export const keepsOwnCertifications = (v: string | null | undefined): v is CertificationCompany => (OWN_CERTIFICATION_SETS as readonly string[]).includes(v ?? "");

/** What a fact's value is read for: an RFP (or none), the company it is about (null is TSI), and its line of business. */
export interface FactSubject {
  rfp_id: string | null;
  company: FactCompany | null;
  line: string | null;
}

/** TSI with no RFP: the registry alone. */
export const REGISTRY_SUBJECT: FactSubject = { rfp_id: null, company: null, line: null };

/**
 * The company whose values a bid by this entity on this line reads: the bidder (rfp/entity.ts), when it keeps its own.
 * A bid left on TSI whose line is one of those companies' (TSI Canada's) reads that company's values too: the CRM's
 * entity is often left at its default, and migration 0113 moved that line's values to the company.
 */
export function factCompany(entity: string | null | undefined, lob: string | null | undefined): FactCompany | null {
  const bidder = biddingEntity(entity, lob);
  if (isFactCompany(bidder)) return bidder;
  const byLine = bidder === "TSI" ? entityForLine(lob) : null;
  return isFactCompany(byLine) ? byLine : null;
}

/** The subject an RFP's answers are read against: that RFP, its company and its line. No RFP is the registry subject. */
export function subjectOfRfp(db: Db, rfp_id: string | null | undefined): FactSubject {
  if (!rfp_id) return REGISTRY_SUBJECT;
  const rfp = db.select({ entity: rfp_opportunities.entity, lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return { rfp_id, company: factCompany(rfp?.entity, rfp?.lob), line: rfp?.lob ?? null };
}

/**
 * The subject of a library entry, by the rule drafting uses to keep another company's answers out
 * (rfp/entity.ts `otherCompanyTags`): an entry tagged for exactly one of the companies that keep
 * their own values is about that company. Untagged, company-wide, or tagged for several (a cross-line
 * article carries every tag): TSI.
 */
export function subjectOfEntry(tags: readonly string[] | null | undefined): FactSubject {
  const companies = [...new Set((tags ?? []).map((t) => entityForLine(t)).filter(isFactCompany))];
  return { rfp_id: null, company: companies.length === 1 ? companies[0] : null, line: null };
}

/** The `source` an RFP's own value carries in place of the registry's, and a line of business's. */
export const RFP_VALUE = "rfp_value";
export const LOB_VALUE = "line_of_business:";
export const COMPANY_VALUE = "entity:";

/** "TSI Canada": how a flag names a company. */
export const companyName = (company: FactCompany): string => COMPANY[company];

/** Overlay rows win over registry rows with the same label. Pure over the rows given. */
export function effectiveFacts(rows: FactRow[]): FactCandidate[] {
  const byLabel = new Map<string, FactCandidate>();
  for (const row of rows) {
    const current = byLabel.get(row.label);
    if (!current) byLabel.set(row.label, { label: row.label, fact: row, superseded: null });
    else if (row.source === "demo_overlay" && current.fact.source !== "demo_overlay")
      byLabel.set(row.label, { label: row.label, fact: row, superseded: current.fact });
    else if (current.fact.source === "demo_overlay" && row.source !== "demo_overlay") current.superseded = row;
  }
  return [...byLabel.values()];
}

/**
 * Every fact with the value that counts for the subject, most specific first: the RFP's own value;
 * then the company's, for a company that keeps its own; then the line of business's, on TSI's bids;
 * then the registry's. A company with no value of its own reads TSI's, marked `borrowed_for`, so a
 * check can say so and nothing proposes TSI's figure to that company's answers.
 */
export function factsFor(db: Db, subject: FactSubject): FactCandidate[] {
  return forSubject(db, effectiveFacts(db.select().from(facts_registry).all()), subject);
}

/** `factsFor` over registry candidates already chosen: a fan-out reads its new registry value for each answer's subject. */
export function forSubject(db: Db, facts: FactCandidate[], subject: FactSubject): FactCandidate[] {
  return valuesFor(db, outsideSet(db, subject, facts), subject);
}

/** D-602: the certification facts the subject's set has no position on are not facts for it. */
function outsideSet(db: Db, subject: FactSubject, facts: FactCandidate[]): FactCandidate[] {
  const hidden = hiddenFor(db, subject);
  return hidden.size ? facts.filter((c) => !hidden.has(c.fact.fact_id)) : facts;
}
const hiddenFor = (db: Db, subject: FactSubject) => certificationFactsOutside(db, keepsOwnCertifications(subject.company) ? subject.company : "TSI");

function valuesFor(db: Db, facts: FactCandidate[], subject: FactSubject): FactCandidate[] {
  const { rfp_id, company, line } = subject;
  const scopes = [
    ...(rfp_id ? [and(eq(fact_values.scope, "rfp"), eq(fact_values.scope_id, rfp_id))] : []),
    ...(company ? [and(eq(fact_values.scope, "entity"), eq(fact_values.scope_id, company))] : []),
    ...(!company && line ? [and(eq(fact_values.scope, "line_of_business"), eq(fact_values.scope_id, line))] : []),
  ];
  if (!facts.length || (!scopes.length && !company)) return facts;
  const values = scopes.length
    ? db
        .select()
        .from(fact_values)
        .where(and(inArray(fact_values.fact_id, facts.map((f) => f.fact.fact_id)), or(...scopes)))
        .all()
    : [];
  const rank = (scope: string) => ["rfp", "entity", "line_of_business"].indexOf(scope);
  return facts.map((c) => {
    const v = values.filter((x) => x.fact_id === c.fact.fact_id).sort((a, b) => rank(a.scope) - rank(b.scope))[0];
    if (!v) return company ? { ...c, borrowed_for: company } : c;
    const source = v.scope === "rfp" ? RFP_VALUE : v.scope === "entity" ? `${COMPANY_VALUE}${v.scope_id}` : `${LOB_VALUE}${v.scope_id}`;
    return { label: c.label, fact: { ...c.fact, value_text: v.value_text, value_number: v.value_number, source }, superseded: c.fact };
  });
}

/** The registry's rows as the subject reads them: each fact's value for the subject in place of TSI's (D-547). */
export function rowsFor(db: Db, rows: readonly FactRow[], subject: FactSubject): FactRow[] {
  const hidden = hiddenFor(db, subject);
  const kept = hidden.size ? rows.filter((r) => !hidden.has(r.fact_id)) : [...rows];
  const read = new Map(valuesFor(db, effectiveFacts(kept), subject).map((c) => [c.fact.fact_id, c.fact] as const));
  return kept.map((r) => read.get(r.fact_id) ?? r);
}

/** True when the candidate is a company's own value: a change to TSI's value does not reach it. */
export const isCompanyValue = (c: FactCandidate): boolean => c.fact.source.startsWith(COMPANY_VALUE);
