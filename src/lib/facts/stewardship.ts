import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { fact_stewardship, facts_registry, people } from "@/lib/domain/schema";
import { extractNumbers } from "@/lib/governance/numbers";
import type { FactRow } from "@/lib/facts/resolve";
import { fanOutFactChanges } from "@/lib/library/fact-links";
import { factEdits } from "./edits";
import { certificationOf, certificationProblem, fieldsFromWords, sameCertification, standardOfFact, writeCertification, type CertificationFields, type CertificationRowValue } from "./certification";
import { APP_SOURCE, DEFAULT_REVIEW_DAYS, REVIEW_DAYS_MAX, REVIEW_DAYS_MIN, REVIEW_RANGE_WORDS } from "./terms";
import { recordEvent } from "@/lib/domain/events";
import { txDb } from "@/lib/domain/tx";
import { tsiDay } from "@/lib/time/days";
import { monthDayYear } from "@/lib/format/date";
import { factCycle, factDueAt, instant, isNever } from "@/lib/library/keeping-terms";
import { instantMs } from "@/lib/time/zone";
import { noNextCheck } from "./next-check";

/**
 * D-101. Every registry fact has a person who keeps it true and a date they last said it still
 * is. A fact nobody has confirmed within its review period is due; the weekly sweep counts them
 * and the registry shows them first. Facts people add here (source "app") live beside the KB's
 * rows: the import rewrites KB rows by id and never touches these, or this table.
 */

export { APP_SOURCE, DEFAULT_REVIEW_DAYS, REVIEW_CHOICES } from "./terms";

export type StewardState = "current" | "due" | "unowned";

export interface Stewardship {
  fact_id: string;
  /** D-554: who keeps the fact up to date. */
  writer: { person_id: string; name: string } | null;
  /** The expert (stored as `owner_id`): who gives the value and signs it off. */
  owner: { person_id: string; name: string } | null;
  backup: { person_id: string; name: string } | null;
  /** Days between checks; null when it is never checked again by date (D-576). */
  review_every_days: number | null;
  /** D-640. The last day the value holds, YYYY-MM-DD (a license's end date); when set, the next check is that day. */
  valid_through: string | null;
  /** The last time a person said the value still holds: a confirmation, else the fact's as-of date. */
  checked_at: string | null;
  checked_by: string | null;
  /** When the next check falls due. Null when the fact was never dated or confirmed. */
  due_at: string | null;
  state: StewardState;
}

export interface FactActResult {
  ok: boolean;
  message: string;
  fact_id?: string;
  /** D-574: the change's correlation id, for Undo on the page's toast (`undoFactValue`). */
  batch?: string;
}

/** A date-only as_of ("2026-06-30") or an ISO time, as epoch ms (D-534); one reading for every Library item (D-554). */
const at = instant;

function stewardshipOf(fact: Pick<FactRow, "fact_id" | "as_of">, row: typeof fact_stewardship.$inferSelect | undefined, names: Map<string, string>, now = Date.now()): Stewardship {
  const cycle = factCycle(row, DEFAULT_REVIEW_DAYS);
  const review_every_days = isNever(cycle) ? null : (cycle as { days: number }).days;
  const confirmed = at(row?.confirmed_at);
  const dated = at(fact.as_of);
  const checked = confirmed ?? dated;
  const valid_through = row?.valid_through ?? null;
  // D-554, D-640: the one due-date sum every Library item uses; a valid-through day sets it.
  const dueIso = factDueAt(checked === null ? null : new Date(checked).toISOString(), cycle, valid_through);
  const due = dueIso === null ? null : Date.parse(dueIso);
  const person = (id: string | null | undefined) => (id && names.has(id) ? { person_id: id, name: names.get(id)! } : null);
  const owner = person(row?.owner_id);
  return {
    fact_id: fact.fact_id,
    writer: person(row?.writer_id),
    owner,
    backup: person(row?.backup_id),
    review_every_days,
    valid_through,
    checked_at: checked === null ? null : new Date(checked).toISOString(),
    checked_by: confirmed !== null ? (row?.confirmed_by ?? null) : null,
    due_at: due === null ? null : new Date(due).toISOString(),
    // D-576: a fact on Never that a person checked once is never due again by date.
    state: !owner ? "unowned" : due === null ? (isNever(cycle) && checked !== null ? "current" : "due") : due <= now ? "due" : "current",
  };
}

/**
 * Whether a fact waits on a check, owned or not: never dated or confirmed, or its period has run out (D-101).
 * D-576: a fact on Never that a person checked once does not.
 */
export function factCheckDue(s: Pick<Stewardship, "due_at" | "checked_at" | "review_every_days">, now: number): boolean {
  if (noNextCheck(s)) return false;
  return !s.due_at || instantMs(s.due_at) <= now;
}

export function factStewardship(db: Db, now = Date.now()): Map<string, Stewardship> {
  const facts = db.select({ fact_id: facts_registry.fact_id, as_of: facts_registry.as_of }).from(facts_registry).all();
  const rows = new Map(db.select().from(fact_stewardship).all().map((r) => [r.fact_id, r] as const));
  const ids = [...new Set([...rows.values()].flatMap((r) => [r.writer_id, r.owner_id, r.backup_id]).filter((x): x is string => !!x))];
  const names = new Map(ids.length ? db.select({ id: people.person_id, name: people.name }).from(people).where(inArray(people.person_id, ids)).all().map((p) => [p.id, p.name] as const) : []);
  return new Map(facts.map((f) => [f.fact_id, stewardshipOf(f, rows.get(f.fact_id), names, now)] as const));
}

export interface StewardCounts {
  facts: number;
  due: number;
  unowned: number;
}

export function stewardCounts(db: Db, now = Date.now()): StewardCounts {
  const all = [...factStewardship(db, now).values()];
  return { facts: all.length, due: all.filter((s) => s.state === "due").length, unowned: all.filter((s) => s.state === "unowned").length };
}

function event(db: Db, event_type: "fact.added" | "fact.value_changed" | "fact.source_set" | "fact.confirmed" | "fact.owner_set" | "fact.writer_set", actor_id: string, fact_id: string, metadata: Record<string, unknown>, reason?: string, correlation_id: string = randomUUID()) {
  recordEvent(db, { correlation_id, event_type, actor_type: "user", actor_id, related_object_type: "fact", related_object_id: fact_id, metadata, reason });
}

/** The fields a value change sets, which its Undo puts back (D-536). */
export type FactValue = Pick<typeof facts_registry.$inferSelect, "value_text" | "value_number" | "unit" | "as_of" | "note">;
export const valueOf = (f: FactValue): FactValue => ({ value_text: f.value_text, value_number: f.value_number, unit: f.unit, as_of: f.as_of, note: f.note });

const factRow = (db: Db, fact_id: string) => db.select().from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get();

function upsertSteward(db: Db, fact_id: string, set: Partial<typeof fact_stewardship.$inferInsert>): string {
  const updated_at = new Date().toISOString();
  db.insert(fact_stewardship)
    .values({ fact_id, ...set, updated_at })
    .onConflictDoUpdate({ target: fact_stewardship.fact_id, set: { ...set, updated_at } })
    .run();
  return updated_at;
}

/**
 * D-536. The check a confirm or a value change replaces, and when the steward row last changed (null
 * when there was no row), kept on its event so Undo puts the row back as it was.
 */
export interface StewardWas {
  previous_confirmed_at: string | null;
  previous_confirmed_by: string | null;
  updated_at_before: string | null;
}
function stewardWas(db: Db, fact_id: string): StewardWas {
  const row = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact_id)).get();
  return { previous_confirmed_at: row?.confirmed_at ?? null, previous_confirmed_by: row?.confirmed_by ?? null, updated_at_before: row ? row.updated_at : null };
}

const personExists = (db: Db, id: string) => !!db.select({ id: people.person_id }).from(people).where(eq(people.person_id, id)).get();

/** D-640. A valid-through day as stored: a real calendar day, YYYY-MM-DD. A day in the past is allowed: the value has run out. */
export const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
export const VALID_THROUGH_WORDS = "Give the day it runs out as a date.";

/**
 * Names who keeps the fact, their backup, and how often it is checked: a number of days, null for Never
 * (D-576), or left out to keep it. D-640: the last day the value holds, null for none, or left out to keep it. The event keeps what the
 * row held before, and when it was last changed (null when there was no row), so Undo this turn
 * can put it back (`./registry-undo`).
 */
export function setFactOwner(db: Db, input: { fact_id: string; owner_id: string | null; backup_id: string | null; review_every_days?: number | null; valid_through?: string | null; actor_id: string; correlation_id?: string }): FactActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A named person sets a fact's expert." };
  const fact = factRow(db, input.fact_id);
  if (!fact) return { ok: false, message: "No registry fact with this id." };
  if (input.owner_id && !personExists(db, input.owner_id)) return { ok: false, message: "Choose an expert from the directory." };
  if (input.backup_id && !personExists(db, input.backup_id)) return { ok: false, message: "Choose a backup from the directory." };
  if (input.owner_id && input.owner_id === input.backup_id) return { ok: false, message: "The backup has to be someone other than the expert." };
  const was = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, input.fact_id)).get();
  // Left out, the cycle stays as it is (a Never stays Never, D-576); a fact with no row yet starts at the default year.
  const days = input.review_every_days === undefined ? (was ? was.review_every_days : DEFAULT_REVIEW_DAYS) : input.review_every_days;
  if (days !== null && (!Number.isInteger(days) || days < REVIEW_DAYS_MIN || days > REVIEW_DAYS_MAX)) return { ok: false, message: REVIEW_RANGE_WORDS };
  const through = input.valid_through === undefined ? (was?.valid_through ?? null) : input.valid_through;
  if (through !== null && !isDay(through)) return { ok: false, message: VALID_THROUGH_WORDS };
  const updated_at = upsertSteward(db, input.fact_id, { owner_id: input.owner_id, backup_id: input.backup_id, review_every_days: days, valid_through: through });
  event(db, "fact.owner_set", input.actor_id, input.fact_id, {
    label: fact.label,
    owner_id: input.owner_id,
    backup_id: input.backup_id,
    review_every_days: days,
    valid_through: through,
    previous_owner_id: was?.owner_id ?? null,
    previous_backup_id: was?.backup_id ?? null,
    // A null before is Never, kept as null; no row before was the default year.
    previous_review_every_days: was ? was.review_every_days : DEFAULT_REVIEW_DAYS,
    previous_valid_through: was?.valid_through ?? null,
    updated_at,
    updated_at_before: was?.updated_at ?? null,
  }, undefined, input.correlation_id);
  const onlyThrough = (was?.owner_id ?? null) === input.owner_id && (was?.backup_id ?? null) === input.backup_id && (was ? was.review_every_days : DEFAULT_REVIEW_DAYS) === days;
  if (onlyThrough && through !== (was?.valid_through ?? null)) return { ok: true, message: through ? `Valid through ${monthDayYear(`${through}T12:00:00.000Z`)}.` : "Valid-through day cleared.", fact_id: input.fact_id };
  return { ok: true, message: input.owner_id ? "Expert saved." : "Expert cleared.", fact_id: input.fact_id };
}

/**
 * D-554. Names who keeps the fact current: its writer. The expert, backup and cycle stay as they are
 * (`setFactOwner`). The event keeps the writer before, so Undo puts it back (`./registry-undo`).
 */
export function setFactWriter(db: Db, input: { fact_id: string; writer_id: string | null; actor_id: string; correlation_id?: string }): FactActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A named person sets a fact's writer." };
  const fact = factRow(db, input.fact_id);
  if (!fact) return { ok: false, message: "No registry fact with this id." };
  const writer_id = input.writer_id?.trim() || null;
  if (writer_id && !personExists(db, writer_id)) return { ok: false, message: "Choose a writer from the directory." };
  const was = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, input.fact_id)).get();
  if ((was?.writer_id ?? null) === writer_id) return { ok: false, message: "That is already the writer." };
  const updated_at = upsertSteward(db, input.fact_id, { writer_id });
  event(db, "fact.writer_set", input.actor_id, input.fact_id, { label: fact.label, writer_id, previous_writer_id: was?.writer_id ?? null, updated_at, updated_at_before: was?.updated_at ?? null }, undefined, input.correlation_id);
  return { ok: true, message: writer_id ? "Writer saved." : "Writer cleared.", fact_id: input.fact_id };
}

/**
 * The day a check is said to have happened, or why it can't be: a real day, today or earlier (D-534). Null means today.
 * A past day is kept at noon UTC, so it reads as the same day in every US zone.
 */
export function checkedOn(on: string | null | undefined, today = tsiDay()): { at: string; day: string | null } | { refused: string } {
  if (!on || on === today) return { at: new Date().toISOString(), day: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(`${on}T12:00:00Z`)) || new Date(`${on}T12:00:00Z`).toISOString().slice(0, 10) !== on) return { refused: "Choose the day it was checked." };
  if (on > today) return { refused: "A check cannot be dated after today." };
  return { at: `${on}T12:00:00.000Z`, day: on };
}

/** The owner (or an admin) says the value still holds: today, or on the day they checked it (D-534). */
export function confirmFact(db: Db, input: { fact_id: string; actor_id: string; on?: string | null }): FactActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A named person confirms a fact." };
  const fact = factRow(db, input.fact_id);
  if (!fact) return { ok: false, message: "No registry fact with this id." };
  const when = checkedOn(input.on);
  if ("refused" in when) return { ok: false, message: when.refused };
  // The check it replaces stays on the record, so a day picked by mistake can be read back and set again.
  const was = stewardWas(db, input.fact_id);
  const updated_at = upsertSteward(db, input.fact_id, { confirmed_at: when.at, confirmed_by: input.actor_id });
  event(db, "fact.confirmed", input.actor_id, input.fact_id, { label: fact.label, value_text: fact.value_text, ...(when.day ? { checked_on: when.day } : {}), confirmed_at: when.at, ...was, updated_at });
  return { ok: true, message: when.day ? `Checked ${monthDayYear(when.at)}.` : "Confirmed as still true.", fact_id: input.fact_id };
}

/** The number check's numeric form of a written value: "10,000+" is 10000, "$44B" is 44e9. */
export function numericValue(value_text: string): { value: number | null; unit: string | null } {
  const m = extractNumbers(value_text)[0];
  return m ? { value: m.value, unit: m.unit } : { value: null, unit: null };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "fact";

/**
 * A new fact, added by a named person, confirmed as of today. `where` says where the value comes
 * from (a document, a person); it is kept as the fact's note. D-579: it may be empty. The fact then
 * reads "No source" and needs verification, so it never reads Verified with nothing to check it by.
 */
export function addFact(db: Db, input: { label: string; value_text: string; unit?: string | null; where: string; owner_id: string | null; actor_id: string; certification?: CertificationRowValue; confirm?: boolean; as_of?: string; figure?: boolean }): FactActResult {
  const label = input.label.trim();
  const value_text = input.value_text.trim();
  const where = input.where.trim();
  if (!input.actor_id.trim()) return { ok: false, message: "A named person adds a fact." };
  if (!label || !value_text) return { ok: false, message: "A fact needs a name and a value." };
  if (input.owner_id && !personExists(db, input.owner_id)) return { ok: false, message: "Choose an expert from the directory." };
  const clash = db.select({ label: facts_registry.label }).from(facts_registry).all().find((f) => f.label.toLowerCase() === label.toLowerCase());
  if (clash) return { ok: false, message: `The registry already has "${clash.label}". Change that one instead.` };

  // A certification's version ("4.0") is not a figure the number check should match (D-553), nor is a license number (D-640).
  const parsed = input.certification || input.figure === false ? { value: null, unit: null } : numericValue(value_text);
  let fact_id = `${APP_SOURCE}-${slug(label)}`;
  for (let n = 2; factRow(db, fact_id); n++) fact_id = `${APP_SOURCE}-${slug(label)}-${n}`;
  const today = tsiDay();
  db.insert(facts_registry)
    .values({ fact_id, label, value_text, value_number: parsed.value, unit: input.unit?.trim() || parsed.unit, source: APP_SOURCE, governance: where ? "verified" : "needs-verification", as_of: input.as_of ?? (input.confirm === false ? null : today), note: where || null })
    .run();
  if (input.certification) writeCertification(db, fact_id, input.certification);
  // `confirm: false` for a fact a script adds on someone else's word: the keeper confirms it on Facts.
  const confirmed = input.confirm === false ? { confirmed_at: null, confirmed_by: null } : { confirmed_at: new Date().toISOString(), confirmed_by: input.actor_id };
  upsertSteward(db, fact_id, { owner_id: input.owner_id, ...confirmed });
  event(db, "fact.added", input.actor_id, fact_id, { label, value_text, owner_id: input.owner_id, ...(input.certification ? { certification: input.certification } : {}) }, where || undefined);
  return { ok: true, message: `Added ${label}.`, fact_id };
}

/**
 * A new value for any fact. Every library answer that states it is read again against the new value
 * (D-085). D-574: on a row the KB file brought in, the value is marked as set in the app
 * (`set_in_app.value`), so the next import keeps it (`keptFactFields`). Undo takes the mark back too.
 */
/**
 * A certification fact (D-553) changes here too, so it has one act and one Undo: `certification` sets
 * its status, version and day; without it, they are read from the words typed (M1).
 */
export function changeFactValue(db: Db, input: { fact_id: string; value_text: string; where: string; actor_id: string; certification?: CertificationFields }): FactActResult {
  const fact = factRow(db, input.fact_id);
  const value_text = input.value_text.trim();
  if (!input.actor_id.trim()) return { ok: false, message: "A named person changes a fact." };
  if (!fact) return { ok: false, message: "No registry fact with this id." };
  if (!value_text) return { ok: false, message: "Give the new value." };
  const certBefore = certificationOf(db, fact.fact_id);
  // D-602: a standard only another company had gets its first TSI U.S. position from the form's fields.
  const firstUs = !certBefore && input.certification ? standardOfFact(db, fact.fact_id) : undefined;
  const certAfter: CertificationRowValue | undefined = certBefore
    ? { standard: certBefore.standard, ...(input.certification ?? fieldsFromWords(certBefore, value_text)) }
    : firstUs && input.certification
      ? { standard: firstUs, ...input.certification }
      : undefined;
  // D-579: the same value with other words is a source added or corrected, which changes the note only. A
  // certification whose fields change keeps the same words when only an unshown field moves (a valid-through
  // day on a standard not held), so that is a value change.
  if (value_text === fact.value_text && (!certBefore || sameCertification(certBefore, certAfter))) return setFactSource(db, { fact_id: fact.fact_id, where: input.where, actor_id: input.actor_id });
  const refused = certAfter && certificationProblem(certAfter);
  if (refused) return { ok: false, message: refused };
  const before = db.select().from(facts_registry).all();
  // D-640: a fact added in the app as not a figure (a license number: its digits are no amount) stays one through a new value.
  const notFigure = fact.source === APP_SOURCE && fact.value_number === null && numericValue(fact.value_text).value !== null;
  const parsed = certAfter || notFigure ? { value: null, unit: null } : numericValue(value_text);
  const after: FactValue = { value_text, value_number: parsed.value, unit: fact.unit ?? parsed.unit, as_of: tsiDay(), note: input.where.trim() || null };
  const was = stewardWas(db, fact.fact_id);
  const confirmed_at = new Date().toISOString();
  // The value and the answers it reads again are one change, so Undo takes them back together.
  const correlation_id = randomUUID();
  // D-574: a KB row keeps a value set here across imports. An app row has no file to guard against.
  const marks_before = fact.set_in_app ?? null;
  const marks_after = fact.source === APP_SOURCE ? marks_before : { ...(marks_before ?? {}), value: { by: input.actor_id, at: confirmed_at } };
  db.update(facts_registry).set({ ...after, set_in_app: marks_after }).where(eq(facts_registry.fact_id, fact.fact_id)).run();
  if (certAfter) writeCertification(db, fact.fact_id, certAfter);
  const updated_at = upsertSteward(db, fact.fact_id, { confirmed_at, confirmed_by: input.actor_id });
  // D-536: what Undo puts back, the value as it was and the check it replaced.
  event(
    db,
    "fact.value_changed",
    input.actor_id,
    fact.fact_id,
    { label: fact.label, from: fact.value_text, to: value_text, before: valueOf(fact), after, marks_before, confirmed_at, ...was, updated_at, ...(certAfter ? { certification_before: certBefore ?? null, certification_after: certAfter } : {}) },
    input.where.trim() || undefined,
    correlation_id,
  );
  const [report] = fanOutFactChanges(db, before, { actor_id: input.actor_id, correlation_id });
  const reread = report?.answers ? ` ${report.answers} library ${report.answers === 1 ? "answer was" : "answers were"} read again${report.now_disagree ? `; ${report.now_disagree} now disagree` : ""}.` : "";
  // D-123: the answers that now disagree come with their edits in the Library Inbox.
  const edits = factEdits(db).find((g) => g.fact_id === fact.fact_id)?.edits.length ?? 0;
  const inbox = edits ? ` ${edits === 1 ? "Its edit is" : "Their edits are"} in the Library Inbox.` : "";
  return { ok: true, message: `Changed to ${value_text}.${reread}${inbox}`, fact_id: fact.fact_id, batch: correlation_id };
}

/**
 * D-579. Where a fact's value comes from, added or corrected without touching the value: only the note
 * changes. No new date, no check, no read of the answers (the value they state is the same). On a KB row the
 * note is marked as set in the app (`set_in_app.note`), so the next import keeps it. Undo puts back the note
 * and its mark only (`reverseFactSource`).
 */
export function setFactSource(db: Db, input: { fact_id: string; where: string; actor_id: string }): FactActResult {
  const fact = factRow(db, input.fact_id);
  if (!input.actor_id.trim()) return { ok: false, message: "A named person changes a fact." };
  if (!fact) return { ok: false, message: "No registry fact with this id." };
  const note = input.where.trim() || null;
  // Only new words save: an empty source on the same value would take one away, which nobody asks for here.
  if (!note || note === (fact.note?.trim() || null)) return { ok: false, message: "Change the value or the source to save." };
  const marks_before = fact.set_in_app ?? null;
  const marks_after = fact.source === APP_SOURCE ? marks_before : { ...(marks_before ?? {}), note: { by: input.actor_id, at: new Date().toISOString() } };
  const correlation_id = randomUUID();
  db.transaction((tx) => {
    tx.update(facts_registry).set({ note, set_in_app: marks_after }).where(eq(facts_registry.fact_id, fact.fact_id)).run();
    event(txDb(tx), "fact.source_set", input.actor_id, fact.fact_id, { label: fact.label, changed: ["note"], before: { note: fact.note ?? null, mark: marks_before?.note ?? null }, after: { note, mark: marks_after?.note ?? null } }, note, correlation_id);
  });
  const message = fact.note?.trim() ? "Source changed." : "Source added.";
  return { ok: true, message, fact_id: fact.fact_id, batch: correlation_id };
}
