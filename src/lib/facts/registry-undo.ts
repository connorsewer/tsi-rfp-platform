import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { certificationOf, removeCertification, sameCertification, writeCertification, type CertificationRowValue } from "./certification";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, withoutReversed, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Principal } from "@/lib/actions/principal";
import { txDb } from "@/lib/domain/tx";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { canonical } from "@/lib/actions/preview";
import { fact_stewardship, facts_registry, workflow_events } from "@/lib/domain/schema";
import { fanOutFactChanges } from "@/lib/library/fact-links";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { valueOf, type FactValue, type StewardWas } from "./stewardship";
import type { FactMarks, FactSide } from "./details";
import { DEFAULT_REVIEW_DAYS } from "./terms";

/**
 * The reverses of setting who keeps a fact and of a name or unit set in the app, for Undo this turn
 * (`@/lib/actions/reverse`). The owner, the backup and how often it is checked go back to what the
 * event says they were, by the same kind of event, and only while the fact's row still holds all
 * three as the act left them. A row the act made goes again unless someone has confirmed the fact
 * since; then it keeps the confirmation, with nobody keeping it.
 */

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const label = (e: WorkflowEventRow) => (typeof meta(e).label === "string" ? `“${meta(e).label as string}”` : "That fact");

const reverseFactOwner: Reverser = (db, e, by) => {
  const m = meta(e);
  const row = e.related_object_id ? db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  // D-640: an event from before valid-through days has no such field, and leaves the day as it is.
  const hasThrough = "valid_through" in m;
  if ((row.owner_id ?? null) !== str(m.owner_id) || (row.backup_id ?? null) !== str(m.backup_id) || row.review_every_days !== m.review_every_days || (hasThrough && (row.valid_through ?? null) !== str(m.valid_through)))
    return { ok: false, why: `Who keeps ${label(e)} has changed since, so it stays as it is now.` };
  const back = {
    owner_id: str(m.previous_owner_id),
    backup_id: str(m.previous_backup_id),
    // D-576: a null before is Never and goes back as null; an event without the field is the default year.
    review_every_days: typeof m.previous_review_every_days === "number" || m.previous_review_every_days === null ? (m.previous_review_every_days as number | null) : DEFAULT_REVIEW_DAYS,
    valid_through: hasThrough ? str(m.previous_valid_through) : (row.valid_through ?? null),
  };
  const madeIt = m.updated_at_before === null;
  // The row's last change goes back too while nothing else has changed it since.
  const untouched = row.updated_at === m.updated_at;
  if (madeIt && untouched && !row.confirmed_at) db.delete(fact_stewardship).where(eq(fact_stewardship.fact_id, row.fact_id)).run();
  else
    db.update(fact_stewardship)
      .set({ ...back, updated_at: untouched && typeof m.updated_at_before === "string" ? m.updated_at_before : new Date().toISOString() })
      .where(eq(fact_stewardship.fact_id, row.fact_id))
      .run();
  appendEvent(db, by.principal, {
    event_type: "fact.owner_set",
    reason: UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: {
      label: m.label ?? null,
      ...back,
      previous_owner_id: row.owner_id ?? null,
      previous_backup_id: row.backup_id ?? null,
      previous_review_every_days: row.review_every_days,
      previous_valid_through: row.valid_through ?? null,
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

/** D-554. The writer goes back, while the fact's row still has the writer the act left. */
const reverseFactWriter: Reverser = (db, e, by) => {
  const m = meta(e);
  const row = e.related_object_id ? db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  if ((row.writer_id ?? null) !== str(m.writer_id)) return { ok: false, why: `Who writes ${label(e)} has changed since, so it stays as it is now.` };
  const back = str(m.previous_writer_id);
  const untouched = row.updated_at === m.updated_at;
  db.update(fact_stewardship)
    .set({ writer_id: back, updated_at: untouched && typeof m.updated_at_before === "string" ? m.updated_at_before : new Date().toISOString() })
    .where(eq(fact_stewardship.fact_id, row.fact_id))
    .run();
  appendEvent(db, by.principal, {
    event_type: "fact.writer_set",
    reason: by.reason ?? UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: { label: m.label ?? null, writer_id: back, previous_writer_id: row.writer_id ?? null, ...reverses(e, by) },
  });
  return { ok: true };
};

/**
 * A name or unit set in the app goes back, with its own marks, while the row still reads as the act left
 * it. D-574: only the fields and mark keys this act changed are compared and put back, so a value changed
 * since (its own `value` mark) neither stops this Undo nor is undone by it.
 */
const reverseFactDetails: Reverser = (db, e, by) => {
  const m = meta(e) as { before?: FactSide; after?: FactSide; changed?: unknown };
  const row = e.related_object_id ? db.select().from(facts_registry).where(eq(facts_registry.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  if (!m.before || !m.after) return { ok: false, why: `${label(e)} cannot be checked against what was changed, so it stays.` };
  const keys = (Array.isArray(m.changed) ? m.changed : []).filter((k): k is "label" | "unit" => k === "label" || k === "unit");
  const own = (side: FactSide) => keys.map((k) => [k, side[k] ?? null, side.set_in_app?.[k] ?? null]);
  const now: FactSide = { label: row.label, unit: row.unit ?? null, set_in_app: row.set_in_app ?? null };
  if (!keys.length || canonical(own(now)) !== canonical(own(m.after))) return { ok: false, why: `${label(e)} has changed since, so it stays as it is now.` };
  const marks: FactMarks = { ...(row.set_in_app ?? {}) };
  for (const k of keys) {
    const was = m.before.set_in_app?.[k];
    if (was) marks[k] = was;
    else delete marks[k];
  }
  const back = { ...Object.fromEntries(keys.map((k) => [k, m.before![k]])), set_in_app: Object.keys(marks).length ? marks : null };
  db.update(facts_registry).set(back).where(eq(facts_registry.fact_id, row.fact_id)).run();
  appendEvent(db, by.principal, {
    event_type: "fact.details_set",
    reason: UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: { label: m.before.label, changed: m.changed ?? [], before: m.after, after: m.before, ...reverses(e, by) },
  });
  return { ok: true };
};



type Checked = StewardWas & { confirmed_at?: string; updated_at?: string };

/**
 * D-536. The check a confirm or a value change wrote goes back to the one it replaced, while it is still the row's last
 * check. A row the act made goes again when nothing else was set on it since; one changed since keeps its own time.
 */
function checkBack(db: Db, fact_id: string, e: WorkflowEventRow) {
  const m = meta(e) as unknown as Checked;
  const row = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact_id)).get();
  if (!row || row.confirmed_at !== m.confirmed_at || row.confirmed_by !== e.actor_id) return;
  const untouched = row.updated_at === m.updated_at;
  if (untouched && m.updated_at_before === null && !row.owner_id && !row.backup_id) {
    db.delete(fact_stewardship).where(eq(fact_stewardship.fact_id, fact_id)).run();
    return;
  }
  db.update(fact_stewardship)
    .set({ confirmed_at: m.previous_confirmed_at ?? null, confirmed_by: m.previous_confirmed_by ?? null, updated_at: untouched && m.updated_at_before ? m.updated_at_before : new Date().toISOString() })
    .where(eq(fact_stewardship.fact_id, fact_id))
    .run();
}

/**
 * D-536. A fact's value goes back to what it was, with the check the change replaced, while the row
 * still reads as the change left it. Every library answer that states it is read again, as the change
 * read them. A value changed since stays, and Undo says who changed it.
 */
/** D-574: the value's mark as it was before the change; a name or unit marked since stays marked. */
function valueMarkBack(now: FactMarks | null, was: FactMarks | null): FactMarks | null {
  const { value: _drop, ...rest } = now ?? {};
  const marks: FactMarks = { ...rest, ...(was?.value ? { value: was.value } : {}) };
  return Object.keys(marks).length ? marks : null;
}

const reverseFactValue: Reverser = (db, e, by) => {
  // D-574: the app's marks as the change found them; older events have none, and leave the marks as they are.
  const m = meta(e) as unknown as Checked & { before?: FactValue; after?: FactValue; marks_before?: FactMarks | null; certification_before?: CertificationRowValue | null; certification_after?: CertificationRowValue };
  const row = e.related_object_id ? db.select().from(facts_registry).where(eq(facts_registry.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  if (!m.before || !m.after) return { ok: false, why: `${label(e)} cannot be checked against what was changed, so it stays.` };
  if (canonical(valueOf(row)) !== canonical(m.after)) {
    const last = db.select({ actor_id: workflow_events.actor_id }).from(workflow_events).where(and(eq(workflow_events.related_object_id, row.fact_id), eq(workflow_events.event_type, "fact.value_changed"))).orderBy(desc(workflow_events.sequence)).get();
    const who = last && last.actor_id !== e.actor_id ? ` ${actorName(last.actor_id, peopleNames(db))} changed it since,` : " It has changed since,";
    return { ok: false, why: `${label(e)} now reads ${row.value_text}.${who} so it stays as it is now.` };
  }
  // D-553: a certification's status, version and day go back with its words, or the check and the words would disagree.
  // D-602: a first TSI U.S. position on a standard only another company had comes back off (`certification_before: null`).
  const certNow = certificationOf(db, row.fact_id);
  if (m.certification_after && certNow && !sameCertification(certNow, m.certification_after)) return { ok: false, why: `${label(e)} has changed since, so it stays as it is now.` };
  const before = db.select().from(facts_registry).all();
  db.update(facts_registry).set({ ...m.before, ...("marks_before" in m ? { set_in_app: valueMarkBack(row.set_in_app ?? null, m.marks_before ?? null) } : {}) }).where(eq(facts_registry.fact_id, row.fact_id)).run();
  if (m.certification_before) writeCertification(db, row.fact_id, m.certification_before);
  else if (m.certification_after) removeCertification(db, row.fact_id, "TSI");
  checkBack(db, row.fact_id, e);
  appendEvent(db, by.principal, {
    event_type: "fact.value_changed",
    reason: by.reason ?? UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: { label: row.label, from: m.after.value_text, to: m.before.value_text, before: m.after, after: m.before, ...(m.certification_after ? { certification_before: m.certification_after, certification_after: m.certification_before ?? undefined } : {}), ...reverses(e, by) },
  });
  // The answers are read again against the value put back; that reading reverses the change's first one.
  const read = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, e.correlation_id), eq(workflow_events.event_type, "library.facts_changed"), eq(workflow_events.related_object_id, row.fact_id)))
    .get();
  fanOutFactChanges(db, before, { actor_id: by.principal.actor_id, undoes: read ? reverses(read, by) : by.undoes_run ? { undoes_run: by.undoes_run } : by.undoes_turn ? { undoes_turn: by.undoes_turn } : {} });
  return { ok: true };
};

/** D-536. A check goes back to the one it replaced, while it is still the fact's last check (#1059's day picker included). */
const reverseFactConfirmed: Reverser = (db, e, by) => {
  const m = meta(e) as unknown as Checked;
  const row = e.related_object_id ? db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  if (!m.confirmed_at || row.confirmed_at !== m.confirmed_at || row.confirmed_by !== e.actor_id) return { ok: false, why: `${label(e)} was checked again since, so the newer check stays.` };
  checkBack(db, row.fact_id, e);
  appendEvent(db, by.principal, {
    event_type: "fact.confirmed",
    reason: UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: { label: meta(e).label ?? null, confirmed_at: m.previous_confirmed_at ?? null, previous_confirmed_at: m.confirmed_at, previous_confirmed_by: e.actor_id, ...reverses(e, by) },
  });
  return { ok: true };
};

/**
 * D-536. A value change's reading of the answers is one change with it: the value's reverse reads them
 * again and records that. So is a delete's (D-580), whose reading may name the registry row the delete
 * uncovered. Any other reading (an import, a later act) has no reverse here, so it refuses.
 */
const reverseFactsRead: Reverser = (db, e) => {
  const same = (type: "fact.value_changed" | "fact.deleted", fact: string | null) =>
    db
      .select({ id: workflow_events.event_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.correlation_id, e.correlation_id), eq(workflow_events.event_type, type), ...(fact === null ? [] : [eq(workflow_events.related_object_id, fact)])))
      .get();
  const change = same("fact.value_changed", e.related_object_id ?? "") ?? same("fact.deleted", null);
  return change ? { ok: true } : { ok: false, why: "Signet read the answers again after this change, and that reading has no Undo of its own." };
};

/**
 * D-579. A source added or corrected goes back to the note it replaced, with the note's mark as it was, while
 * the note still reads as the change left it. The value was not changed, so no answer is read again.
 */
type SourceSide = { note: string | null; mark: { by: string; at: string } | null };
const reverseFactSource: Reverser = (db, e, by) => {
  const m = meta(e) as { before?: SourceSide; after?: SourceSide };
  const row = e.related_object_id ? db.select().from(facts_registry).where(eq(facts_registry.fact_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${label(e)} is no longer in the registry, so there is nothing to put back.` };
  if (!m.before || !m.after) return { ok: false, why: `${label(e)} cannot be checked against what was changed, so it stays.` };
  if ((row.note ?? null) !== m.after.note) return { ok: false, why: `The source of ${label(e)} has changed since, so it stays as it is now.` };
  const { note: _drop, ...rest } = row.set_in_app ?? {};
  const marks: FactMarks = { ...rest, ...(m.before.mark ? { note: m.before.mark } : {}) };
  db.update(facts_registry).set({ note: m.before.note, set_in_app: Object.keys(marks).length ? marks : null }).where(eq(facts_registry.fact_id, row.fact_id)).run();
  appendEvent(db, by.principal, {
    event_type: "fact.source_set",
    reason: UNDID,
    related_object_type: "fact",
    related_object_id: row.fact_id,
    metadata: { label: row.label, changed: ["note"], before: m.after, after: m.before, ...reverses(e, by) },
  });
  return { ok: true };
};

export const REGISTRY_REVERSERS = {
  "fact.source_set": reverseFactSource,
  "fact.owner_set": reverseFactOwner,
  "fact.writer_set": reverseFactWriter,
  "fact.details_set": reverseFactDetails,
  "fact.value_changed": reverseFactValue,
  "fact.confirmed": reverseFactConfirmed,
  "library.facts_changed": reverseFactsRead,
} satisfies Record<string, Reverser>;

/**
 * D-574. Undo on the page's toast after "Change value": the value that change replaced comes back, and
 * the answers it read again are read against it, as Undo in Ask does (`reverseFactValue`).
 */
export function undoFactValue(db: Db, principal: Principal, input: { batch: string }): { ok: boolean; message: string } {
  // D-579: Change value with the same value changes the source only, under its own event.
  const changes = db.select().from(workflow_events).where(inArray(workflow_events.event_type, ["fact.value_changed", "fact.source_set"])).all() as WorkflowEventRow[];
  const e = changes.find((x) => x.correlation_id === input.batch);
  if (!e) return { ok: false, message: "No value was changed, so there is nothing to put back." };
  const source = e.event_type === "fact.source_set";
  if (!withoutReversed(changes).some((x) => x.event_id === e.event_id)) return { ok: false, message: source ? "That source is back already." : "That value is back already." };
  const by: Reversing = { principal, undoes_turn: input.batch, reason: source ? "Undo on Library › Facts put back a fact's source." : "Undo on Library › Facts put back a fact's value." };
  const r = db.transaction((t) => (source ? reverseFactSource : reverseFactValue)(txDb(t), e, by));
  const m = meta(e) as { label?: string; from?: string };
  if (!r.ok) return { ok: false, message: r.why };
  return { ok: true, message: source ? `The source of ${m.label ?? "the fact"} is back as it was.` : `${m.label ?? "The fact"} reads ${m.from ?? "its old value"} again.` };
}

/** The fact's value changes that still stand: changed, and not put back by an Undo since. */
const standingChanges = (db: Db, fact_id: string): WorkflowEventRow[] =>
  withoutReversed(
    db.select().from(workflow_events).where(and(eq(workflow_events.related_object_id, fact_id), eq(workflow_events.event_type, "fact.value_changed"))).orderBy(asc(workflow_events.sequence)).all() as WorkflowEventRow[],
  );

/**
 * D-553, Design MUST 5: the last change to a fact that still stands, so its panel keeps an Undo after
 * the toast has gone (`undoFactValue` by its batch). Null when the value reads as nobody changed it in the app, the last
 * change was undone, or the value has moved since (an import, say), so the panel never offers an Undo that cannot run.
 */
export function lastFactChange(db: Db, fact_id: string): { batch: string; by: string; at: string; from: string } | null {
  const e = standingChanges(db, fact_id).at(-1);
  if (!e) return null;
  const m = meta(e) as { from?: string; to?: string };
  const now = db.select({ value_text: facts_registry.value_text }).from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get();
  if (m.to !== undefined && now?.value_text !== m.to) return null;
  return { batch: e.correlation_id, by: e.actor_id, at: e.event_at, from: m.from ?? "" };
}
