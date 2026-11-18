import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { fact_values, facts_registry, rfp_opportunities } from "@/lib/domain/schema";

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
}

/** What a fact's value is read for. The registry subject reads the registry alone. */
export interface FactSubject {
  rfp_id: string | null;
}

export const REGISTRY_SUBJECT: FactSubject = { rfp_id: null };

/** The subject an RFP's answers are read against: that RFP. */
export const subjectOfRfp = (rfp_id: string | null | undefined): FactSubject => (rfp_id ? { rfp_id } : REGISTRY_SUBJECT);

/** The `source` an RFP's own value carries in place of the registry's, and a line of business's. */
export const RFP_VALUE = "rfp_value";
export const LOB_VALUE = "line_of_business:";

export const CERTIFICATIONS_LABEL = "Certifications";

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

/** The certifications fact as the checks read it, from rows already loaded. */
export function certificationsFact<R extends FactRow>(rows: R[]): R | undefined {
  // effectiveFacts hands back one of the rows given, so the row keeps its own type.
  return effectiveFacts(rows).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact as R | undefined;
}

/** Every fact with the value that counts for the subject. */
export function factsFor(db: Db, subject: FactSubject): FactCandidate[] {
  const facts = effectiveFacts(db.select().from(facts_registry).all());
  const { rfp_id } = subject;
  if (!rfp_id || !facts.length) return facts;
  const lob = db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.lob ?? null;
  const scopes = [and(eq(fact_values.scope, "rfp"), eq(fact_values.scope_id, rfp_id)), ...(lob ? [and(eq(fact_values.scope, "line_of_business"), eq(fact_values.scope_id, lob))] : [])];
  const values = db
    .select()
    .from(fact_values)
    .where(and(inArray(fact_values.fact_id, facts.map((f) => f.fact.fact_id)), or(...scopes)))
    .all();
  if (!values.length) return facts;
  return facts.map((c) => {
    const mine = values.filter((v) => v.fact_id === c.fact.fact_id);
    const v = mine.find((x) => x.scope === "rfp") ?? mine[0];
    if (!v) return c;
    const source = v.scope === "rfp" ? RFP_VALUE : `${LOB_VALUE}${v.scope_id}`;
    return { label: c.label, fact: { ...c.fact, value_text: v.value_text, value_number: v.value_number, source }, superseded: c.fact };
  });
}

/** The certifications fact that counts for the subject: what the certification check reads. */
export function certificationsFor(db: Db, subject: FactSubject): FactRow | undefined {
  return factsFor(db, subject).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact;
}

/** The certifications words the certification check reads for the subject. */
export const certificationsText = (db: Db, subject: FactSubject): string | undefined => certificationsFor(db, subject)?.value_text;
