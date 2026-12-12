import { and, eq, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { fact_values, facts_registry, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { fanOutCompanyValue, type FanOutReport } from "@/lib/library/fact-links";
import { certificationOf, certificationProblem, fieldsFromWords, removeCertification, sameCertification, standardOfFact, writeCertification, type CertificationRowValue } from "./certification";
import { companyName, effectiveFacts, FACT_COMPANIES, isFactCompany, keepsOwnCertifications, type FactCompany } from "./resolve";
import { numericValue } from "./stewardship";

/**
 * D-547. A fact's own value for one TSI company (TSI Canada, DebtNext, VetVantage), set or taken back
 * from the fact's panel, with Undo. TSI's value is the registry's; a company with no value of its own
 * reads TSI's (`resolve.ts`). Setting or taking back a company's value reads that company's library
 * answers again against what they now read, model-free.
 *
 * The value lives in `fact_values` with the `entity` scope, which the registry import never rewrites.
 * One event, `fact.company_value_set`, records the value before and after, so Undo puts back exactly
 * the row that was there, while nobody has changed it since.
 *
 * D-602. On a certification fact the company's value is its own position on the standard: the words in
 * `fact_values` and the status, version and day in `fact_certifications` under the company, written and
 * taken back together in this one act, so the check and the words never disagree. A company with no
 * position on a standard does not have it; it never reads TSI's (U.S.) position. Only the companies that
 * keep their own set (`OWN_CERTIFICATION_SETS`) have one; the others read TSI's set.
 */

const EVENT = "fact.company_value_set";

/** A company's kept value as a row holds it; null is no value of its own. `certification` on a certification fact (D-602). */
type Kept = { value_text: string; value_number: number | null; reason: string | null; set_by: string; set_at: string; certification?: CertificationRowValue | null } | null;

export interface CompanyValueRow {
  company: FactCompany;
  /** "TSI Canada". */
  name: string;
  value_text: string;
  /** Where it comes from, in the words of whoever set it. */
  reason: string | null;
  set_by: string;
  set_at: string;
}

/** `fact_id` when the act added the fact itself (D-602): its Undo is the delete. */
export type CompanyValueResult = { ok: true; message: string; batch: string; fact_id?: string } | { ok: false; message: string };

/** The fact's own values for the companies that keep one, in the companies' order. */
export function companyValues(db: Db, fact_id: string): CompanyValueRow[] {
  const rows = db.select().from(fact_values).where(and(eq(fact_values.fact_id, fact_id), eq(fact_values.scope, "entity"))).all();
  return FACT_COMPANIES.flatMap((company) => {
    const r = rows.find((x) => x.scope_id === company);
    return r ? [{ company, name: companyName(company), value_text: r.value_text, reason: r.reason, set_by: r.set_by, set_at: r.set_at }] : [];
  });
}

const where = (fact_id: string, company: FactCompany) => and(eq(fact_values.fact_id, fact_id), eq(fact_values.scope, "entity"), eq(fact_values.scope_id, company));
const keptOf = (db: Db, fact_id: string, company: FactCompany): Kept => {
  const r = db.select().from(fact_values).where(where(fact_id, company)).get();
  const certification = certificationOf(db, fact_id, company) ?? null;
  return r ? { value_text: r.value_text, value_number: r.value_number, reason: r.reason, set_by: r.set_by, set_at: r.set_at, ...(certification ? { certification } : {}) } : null;
};
const sameCert = (a: CertificationRowValue | null | undefined, b: CertificationRowValue | null | undefined) => (!a || !b ? !a === !b : sameCertification(a, b));
const same = (a: Kept, b: Kept) => (a === null || b === null ? a === b : a.value_text === b.value_text && a.set_at === b.set_at && a.set_by === b.set_by && sameCert(a.certification, b.certification));

/** Puts the kept value as given: a row, or none, with the company's certification position when it has one (D-602). */
function write(db: Db, fact_id: string, company: FactCompany, kept: Kept) {
  if (!kept?.certification) removeCertification(db, fact_id, company);
  if (!kept) return void db.delete(fact_values).where(where(fact_id, company)).run();
  const { certification, ...value } = kept;
  db.insert(fact_values)
    .values({ fact_id, scope: "entity", scope_id: company, ...value })
    .onConflictDoUpdate({ target: [fact_values.fact_id, fact_values.scope, fact_values.scope_id], set: value })
    .run();
  if (certification) writeCertification(db, fact_id, certification, company);
}

/** The registry row a company value is kept against: the row that counts for its name. A row another replaced is refused, since nothing reads it. */
function countingFact(db: Db, fact_id: string): { ok: true; label: string; value_text: string } | { ok: false; message: string } {
  const row = db.select().from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get();
  if (!row) return { ok: false, message: "No registry fact with this id." };
  const c = effectiveFacts(db.select().from(facts_registry).all()).find((x) => x.label === row.label);
  if (c && c.fact.fact_id !== fact_id) return { ok: false, message: `This row of ${row.label} was replaced, so nothing reads it. Set the company's value on the row that replaced it.` };
  return { ok: true, label: row.label, value_text: row.value_text };
}

const reread = (r: FanOutReport | null) => (r?.answers ? ` ${r.answers} library ${r.answers === 1 ? "answer was" : "answers were"} read again${r.now_disagree ? `; ${r.now_disagree} now disagree` : ""}.` : "");

/** What a company's value change says, before and after, in one place for the act and its Undo. A certification taken back is not on file for it (D-602). */
const said = (label: string, name: string, registry: string, after: Kept, certification: boolean) =>
  after && certification ? `${name} now reads ${after.value_text}` : after ? `${name} now reads ${label} as ${after.value_text}.` : certification ? `${name} has no ${label} in Facts now.` : `${name} reads TSI's value for ${label} again, ${registry}.`;

/**
 * Sets a company's own value for a fact, or takes it back (`value_text: null`). Anyone who edits
 * (D-536). Where the value comes from is optional (D-579): without it the value reads "No source". The same
 * value with other words changes the source only, and reads no answer again.
 */
export function setCompanyValue(
  db: Db,
  principal: Pick<Principal, "actor_id" | "correlation_id" | "via">,
  input: { fact_id: string; company: string; value_text: string | null; where: string; certification?: CertificationRowValue },
): CompanyValueResult {
  if (!isFactCompany(input.company)) return { ok: false, message: "Only TSI Canada, DebtNext and VetVantage keep their own values." };
  const company = input.company;
  const fact = countingFact(db, input.fact_id);
  if (!fact.ok) return fact;
  const name = companyName(company);
  const before = keptOf(db, input.fact_id, company);
  const value_text = input.value_text?.trim() ?? null;
  if (value_text === null && !before) return { ok: false, message: `${name} has no value of its own for ${fact.label}.` };
  const reason = input.where.trim() || null;
  // D-602: on a certification fact, the company's status comes with its words: given by the form, else read from
  // the words as TSI's own change reads them (M1), starting from the company's position, or TSI's for a first one.
  // Any company's position marks a certification fact; a standard only another company had has no TSI row (D-602).
  const standard = input.certification?.standard ?? standardOfFact(db, input.fact_id);
  const tsi = certificationOf(db, input.fact_id);
  if (standard && !keepsOwnCertifications(company)) return { ok: false, message: `${name} reads TSI's certifications. Only TSI Canada keeps its own.` };
  const certification: CertificationRowValue | null =
    standard && value_text
      ? input.certification ?? { standard, ...fieldsFromWords(before?.certification ?? tsi ?? { standard, status: "not_held", version: null, valid_through: null }, value_text) }
      : null;
  const refused = certification && certificationProblem(certification);
  if (refused) return { ok: false, message: refused };
  // D-579: the same value with other words changes where it comes from only; nothing is read again.
  const sourceOnly = value_text !== null && value_text === before?.value_text && sameCert(certification, before?.certification);
  if (value_text !== null) {
    if (!value_text) return { ok: false, message: "Give the value." };
    if (sourceOnly && (!reason || reason === (before?.reason?.trim() || null))) return { ok: false, message: "Change the value or the source to save." };
  }
  const after: Kept =
    value_text === null
      ? null
      : { value_text, value_number: standard ? null : numericValue(value_text).value, reason, set_by: principal.actor_id, set_at: new Date().toISOString(), ...(certification ? { certification } : {}) };
  db.transaction((t) => {
    const tx = txDb(t);
    write(tx, input.fact_id, company, after);
    appendEvent(tx, principal, {
      event_type: EVENT,
      related_object_type: "fact",
      related_object_id: input.fact_id,
      metadata: { label: fact.label, company, before, after },
      reason: after?.reason ?? null,
    });
  });
  if (sourceOnly) return { ok: true, message: before?.reason?.trim() ? `${name}'s source for ${fact.label} changed.` : `${name}'s source for ${fact.label} added.`, batch: principal.correlation_id };
  const report = fanOutCompanyValue(db, { fact_id: input.fact_id, company, from: before?.value_text ?? fact.value_text, actor_id: principal.actor_id, correlation_id: principal.correlation_id });
  return { ok: true, message: `${said(fact.label, name, fact.value_text, after, !!standard)}${reread(report)}`, batch: principal.correlation_id };
}

type Meta = { label?: string; company?: string; before?: Kept; after?: Kept };
const metaOf = (e: WorkflowEventRow) => (e.metadata ?? {}) as Meta;

/**
 * The reverse of a company value set or taken back: the row goes back to what the event says it was,
 * while it still holds what the event left. That company's answers are read again against it, as the
 * change read them, so Undo this turn and the panel's Undo leave the same record.
 */
export const reverseCompanyValue: Reverser = (db, e, by) => {
  const m = metaOf(e);
  const fact_id = e.related_object_id ?? "";
  if (!isFactCompany(m.company) || m.before === undefined || m.after === undefined) return { ok: false, why: "That change cannot be checked against what it changed, so it stays." };
  const company = m.company;
  const name = companyName(company);
  const now = keptOf(db, fact_id, company);
  if (!same(now, m.after)) return { ok: false, why: `${name}'s value for ${m.label ?? "the fact"} has changed since, so it stays as it is now.` };
  write(db, fact_id, company, m.before);
  appendEvent(db, by.principal, {
    event_type: EVENT,
    reason: by.reason ?? UNDID,
    related_object_type: "fact",
    related_object_id: fact_id,
    metadata: { label: m.label ?? null, company, before: m.after, after: m.before, ...reverses(e, by) },
  });
  // That company's answers are read again against what they read now, as the change read them.
  const registry = db.select({ value_text: facts_registry.value_text }).from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get();
  // D-579: a change to the source alone read nothing, so its Undo reads nothing either.
  if (registry && (m.before?.value_text !== m.after?.value_text || !sameCert(m.before?.certification, m.after?.certification))) fanOutCompanyValue(db, { fact_id, company, from: m.after?.value_text ?? registry.value_text, actor_id: by.principal.actor_id, correlation_id: by.principal.correlation_id });
  return { ok: true };
};

export const COMPANY_VALUE_REVERSERS = { [EVENT]: reverseCompanyValue } satisfies Record<string, Reverser>;

/** Undo on the panel's toast: the value the set or take-back replaced comes back, while nobody has changed it since. */
export function undoCompanyValue(db: Db, principal: Principal, input: { batch: string }): { ok: boolean; message: string } {
  const e = db.select().from(workflow_events).where(and(eq(workflow_events.event_type, EVENT), eq(workflow_events.correlation_id, input.batch))).get() as WorkflowEventRow | undefined;
  if (!e) return { ok: false, message: "Nothing was changed, so there is nothing to put back." };
  const undone = db.select({ id: workflow_events.event_id }).from(workflow_events).where(sql`json_extract(${workflow_events.metadata}, '$.reverses') = ${e.event_id}`).get();
  if (undone) return { ok: false, message: "That change is undone already." };
  const m = metaOf(e);
  const by: Reversing = { principal, undoes_turn: input.batch, reason: "Undo on a fact's panel put this back." };
  const r = db.transaction((t) => reverseCompanyValue(txDb(t), e, by));
  if (!r.ok) return { ok: false, message: r.why };
  const fact = db.select({ value_text: facts_registry.value_text }).from(facts_registry).where(eq(facts_registry.fact_id, e.related_object_id ?? "")).get();
  const cert = !!standardOfFact(db, e.related_object_id ?? "");
  const back =
    m.before && m.after && m.before.value_text === m.after.value_text && sameCert(m.before.certification, m.after.certification)
      ? `${companyName(m.company as FactCompany)}'s source for ${m.label ?? "the fact"} is back as it was.`
      : said(m.label ?? "the fact", companyName(m.company as FactCompany), fact?.value_text ?? "", m.before ?? null, cert);
  return { ok: true, message: back };
}
