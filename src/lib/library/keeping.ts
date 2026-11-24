import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { policy } from "@/config/policy";
import { reverseChanges, changeOf } from "@/lib/actions/undo-core";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { content_items, fact_stewardship, people, workflow_events } from "@/lib/domain/schema";
import { isRetired } from "@/lib/domain/trust-sets";
import { factStewardship, setFactOwner, setFactWriter } from "@/lib/facts/stewardship";
import { DEFAULT_REVIEW_DAYS } from "@/lib/facts/terms";
import { registryOverlayView } from "@/lib/governance/registry";
import { assignContentOwner, assignContentWriter } from "./owner";
import { setEntryRecheck } from "./entry-acts";
import { libraryListFingerprint } from "./fingerprint";
import { whoReader } from "./needs";
import { earlyRechecks, entryCycle, recheckDue } from "./review-cadence";
import { outOfDateRead } from "./staleness";
import { FACT_DAYS, factCycle, NEVER, NOBODY, statusOf, type Cycle, type CycleChoice, type KeepStatus } from "./keeping-terms";

export * from "./keeping-terms";

/**
 * D-554. Who keeps each Library item and where it stands: one row per live entry, document and fact,
 * with its Writer (who keeps it current), its Expert (who supplies the content or signs it off, else the
 * subject area's expert from the map), its cycle, its last check, its next check and one status. Read
 * only, from the stores that exist (`content_items`, `fact_stewardship`); the Writers page, the Library
 * and Facts filters and Ask all read this, so a count means the same thing everywhere.
 *
 * The batch writes below are the only way a page changes writer, expert or cycle across items: each
 * kind goes through its own one writer, every event in a batch carries the batch id as its correlation
 * id, and `undoKeeping` takes the whole batch back, entries and facts together.
 */

export type KeepKind = "entry" | "document" | "fact";

export interface KeepRow {
  /** `entry:<id>`, `document:<id>` or `fact:<id>`. */
  key: string;
  kind: KeepKind;
  id: string;
  title: string;
  href: string;
  /** People ids. A person who left counts as none. */
  writer: string | null;
  expert: string | null;
  /** The expert came from the subject area map, not the item. */
  expertFromArea: boolean;
  /** Null for a document, which renews from its valid-through date. */
  cycle: Cycle | null;
  checkedAt: string | null;
  dueAt: string | null;
  status: KeepStatus;
  /** Why it is due early (a rework mark, an out-of-date read), else null. */
  early: string | null;
}

const memo = new WeakMap<Db, { key: string; rows: readonly KeepRow[] }>();

/** Every live item, kept; memoised on the Library's fingerprint and the hour, as `needs.ts` is. */
export function keepingOf(db: Db, now: Date = new Date()): readonly KeepRow[] {
  const key = `${libraryListFingerprint(db)}|${now.toISOString().slice(0, 13)}`;
  const hit = memo.get(db);
  if (hit && hit.key === key) return hit.rows;
  const rows = readKeeping(db, now);
  memo.set(db, { key, rows });
  return rows;
}

function readKeeping(db: Db, now: Date): KeepRow[] {
  const who = whoReader(db, now);
  const named = (id: string | null | undefined) => (who.usable(id) ? id : null);
  const window = policy.library.review_due_window_days.value;
  const early = earlyRechecks(db);
  const out: KeepRow[] = [];

  const entries = db
    .select({
      id: content_items.content_item_id,
      title: content_items.title,
      type: content_items.content_type,
      trust: content_items.trust_status,
      owner: content_items.owner_id,
      writer: content_items.writer_id,
      domains: content_items.domain_tags,
      cadence: content_items.review_cadence,
      reviewed: content_items.last_reviewed_at,
      next: content_items.next_review_due_at,
      metadata: content_items.metadata,
      content_hash: content_items.content_hash,
    })
    .from(content_items)
    .all();
  for (const e of entries) {
    if (isRetired(e.trust)) continue;
    const ownExpert = named(e.owner);
    const areaExpert = ownExpert ? null : who.area(e.domains ?? []);
    const base = { id: e.id, title: e.title, href: `/content/${e.id}`, writer: named(e.writer), expert: ownExpert ?? areaExpert, expertFromArea: !ownExpert && !!areaExpert };
    if (e.type === "attachment") {
      // A document renews from its valid-through date (D-021), not a cycle.
      const through = typeof e.metadata?.valid_through === "string" ? (e.metadata.valid_through as string) : null;
      out.push({ ...base, key: `document:${e.id}`, kind: "document", cycle: null, checkedAt: e.reviewed, dueAt: through, early: null, status: statusOf({ checkedAt: e.reviewed ?? through, dueAt: through }, now, window) });
      continue;
    }
    const cycle = entryCycle(e.domains ?? [], e.cadence);
    // Never decided in Signet: nothing to count a next check from yet.
    const checkedAt = e.trust === "imported_unreviewed" ? null : e.reviewed;
    const stale = checkedAt ? outOfDateRead({ metadata: e.metadata, content_hash: e.content_hash, last_reviewed_at: e.reviewed }) : null;
    const why = early.get(e.id)?.find((f) => !e.reviewed || f.at > e.reviewed)?.why ?? (stale ? "The fact checker reads it as out of date" : null);
    const due = checkedAt ? recheckDue({ next_review_due_at: e.next, last_reviewed_at: checkedAt, domain_tags: e.domains ?? [], review_cadence: e.cadence }) : null;
    // A stale trust status says a person already found it out of date.
    const status = e.trust === "stale" ? "overdue" : statusOf({ checkedAt, dueAt: due, early: !!why }, now, window);
    out.push({ ...base, key: `entry:${e.id}`, kind: "entry", cycle, checkedAt, dueAt: due, early: why, status });
  }

  const steward = factStewardship(db, now.getTime());
  const kept = new Map(db.select().from(fact_stewardship).all().map((s) => [s.fact_id, s] as const));
  for (const f of registryOverlayView(db)) {
    if (f.superseded_by) continue;
    const s = steward.get(f.fact_id);
    const k = kept.get(f.fact_id);
    out.push({
      key: `fact:${f.fact_id}`,
      kind: "fact",
      id: f.fact_id,
      title: f.label,
      href: `/content/facts?q=${encodeURIComponent(f.label)}`,
      writer: named(k?.writer_id),
      expert: named(k?.owner_id),
      expertFromArea: false,
      cycle: factCycle(k, DEFAULT_REVIEW_DAYS),
      checkedAt: s?.checked_at ?? null,
      dueAt: s?.due_at ?? null,
      early: null,
      status: statusOf({ checkedAt: s?.checked_at ?? null, dueAt: s?.due_at ?? null }, now, window),
    });
  }
  return out;
}

/** What a list of kept items is filtered by: values within one field are OR, fields are AND. `none`: nobody named. */
export interface KeepFilter {
  writer?: readonly string[];
  expert?: readonly string[];
  status?: readonly KeepStatus[];
  kind?: readonly KeepKind[];
}

const matches = (values: readonly string[] | undefined, v: string | null) => !values?.length || values.includes(v ?? NOBODY);

/** The one filter rule the Writers page, the Library, Facts, the CSV and Ask share. */
export function filterKeeping<R extends KeepRow>(rows: readonly R[], f: KeepFilter): R[] {
  return rows.filter((r) => matches(f.writer, r.writer) && matches(f.expert, r.expert) && (!f.status?.length || f.status.includes(r.status)) && (!f.kind?.length || f.kind.includes(r.kind)));
}

/** Counts by status for one writer's rows. An item with no writer counts toward nobody's. */
export function statusCounts(rows: readonly KeepRow[]): Record<KeepStatus, number> {
  const c: Record<KeepStatus, number> = { overdue: 0, due_soon: 0, current: 0, not_checked: 0 };
  for (const r of rows) c[r.status]++;
  return c;
}

export type KeepItemRef = { kind: KeepKind; id: string };
export type BatchResult = { ok: true; batch_id: string; changed: number; message: string } | { ok: false; message: string };

function batch(refs: readonly KeepItemRef[], each: (ref: KeepItemRef, batch_id: string) => { ok: boolean }, db: Db, said: (n: number) => string): BatchResult {
  if (!refs.length) return { ok: false, message: "Choose at least one item." };
  const batch_id = randomUUID();
  let changed = 0;
  db.transaction(() => {
    for (const ref of refs) if (each(ref, batch_id).ok) changed++;
  });
  return changed ? { ok: true, batch_id, changed, message: said(changed) } : { ok: false, message: "Nothing changed." };
}

const items = (n: number) => (n === 1 ? "1 item" : `${n.toLocaleString("en-US")} items`);
const personOk = (db: Db, id: string | null) => !id || !!db.select({ id: people.person_id }).from(people).where(eq(people.person_id, id)).get();

/** Names the writer of every item given (null clears it), as one batch with one Undo. */
export function setWriter(db: Db, input: { items: readonly KeepItemRef[]; writer_id: string | null; actor_id: string }): BatchResult {
  if (!personOk(db, input.writer_id)) return { ok: false, message: "Choose a writer from People." };
  return batch(
    input.items,
    (ref, batch_id) =>
      ref.kind === "fact"
        ? setFactWriter(db, { fact_id: ref.id, writer_id: input.writer_id, actor_id: input.actor_id, correlation_id: batch_id })
        : assignContentWriter(db, { content_item_id: ref.id, writer_id: input.writer_id, actor_id: input.actor_id, batch_id }),
    db,
    (n) => `Writer ${input.writer_id ? "set" : "cleared"} on ${items(n)}.`,
  );
}

/** Names the expert of every item given (null clears it): today's owner events, so earlier Undo still reads them. */
export function setExpert(db: Db, input: { items: readonly KeepItemRef[]; expert_id: string | null; actor_id: string }): BatchResult {
  if (!personOk(db, input.expert_id)) return { ok: false, message: "Choose an expert from People." };
  return batch(
    input.items,
    (ref, batch_id) => {
      if (ref.kind !== "fact") return assignContentOwner(db, { content_item_id: ref.id, owner_id: input.expert_id, actor_id: input.actor_id, batch_id });
      const k = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, ref.id)).get();
      if ((k?.owner_id ?? null) === input.expert_id) return { ok: false };
      // The backup stays unless it is the new expert.
      const backup = k?.backup_id && k.backup_id !== input.expert_id ? k.backup_id : null;
      return setFactOwner(db, { fact_id: ref.id, owner_id: input.expert_id, backup_id: backup, review_every_days: k ? k.review_every_days : DEFAULT_REVIEW_DAYS, actor_id: input.actor_id, correlation_id: batch_id });
    },
    db,
    (n) => `Expert ${input.expert_id ? "set" : "cleared"} on ${items(n)}.`,
  );
}

/**
 * Sets how often every item given is checked, from the one list, or Never (D-576). A document renews from
 * its date, so it is left as it is.
 */
export function setCycle(db: Db, input: { items: readonly KeepItemRef[]; every: CycleChoice; actor_id: string }): BatchResult {
  const cadence = ({ 1: "monthly", 3: "quarterly", 6: "semiannual", 12: "annual", 24: "biennial", [NEVER]: NEVER } as const)[input.every];
  if (!cadence) return { ok: false, message: "Choose how often it is checked." };
  return batch(
    input.items,
    (ref, batch_id) => {
      if (ref.kind === "document") return { ok: false };
      if (ref.kind === "entry") return setEntryRecheck(db, { content_item_id: ref.id, cadence, actor_id: input.actor_id, correlation_id: batch_id });
      const k = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, ref.id)).get();
      const days = input.every === NEVER ? null : FACT_DAYS[input.every];
      if ((k ? k.review_every_days : DEFAULT_REVIEW_DAYS) === days) return { ok: false };
      return setFactOwner(db, { fact_id: ref.id, owner_id: k?.owner_id ?? null, backup_id: k?.backup_id ?? null, review_every_days: days, actor_id: input.actor_id, correlation_id: batch_id });
    },
    db,
    (n) => `Check cycle set on ${items(n)}.`,
  );
}

/** The kinds of event a keeping batch writes. */
const BATCH_EVENTS = ["content.writer_assigned", "content.owner_assigned", "content.review_cadence_set", "content.review_date_set", "fact.writer_set", "fact.owner_set"] as const;

/**
 * The page's Undo for one keeping batch: every event it wrote, entries and facts together, taken back
 * through the one reverser registry, newest first. A change someone made since stays, and says so.
 */
export function undoKeeping(db: Db, principal: Principal, input: { batch_id: string }): { ok: boolean; message: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, input.batch_id), inArray(workflow_events.event_type, [...BATCH_EVENTS])))
    .orderBy(asc(workflow_events.sequence))
    .all() as WorkflowEventRow[];
  // An event of this batch that a reversing event names is back already.
  if (!events.length) return { ok: false, message: "Nothing to put back." };
  const reversed = new Set(
    db
      .select({ m: workflow_events.metadata })
      .from(workflow_events)
      .where(inArray(sql`json_extract(${workflow_events.metadata}, '$.reverses')`, events.map((e) => e.event_id)))
      .all()
      .map((r) => (r.m as { reverses?: string } | null)?.reverses)
      .filter((x): x is string => !!x),
  );
  const open = events.filter((e) => !reversed.has(e.event_id));
  if (!open.length) return { ok: false, message: "Nothing to put back." };
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of [...open].reverse()) changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  const done = db.transaction((tx) =>
    reverseChanges(tx, changes.values(), { principal, undoes_turn: input.batch_id, reason: "Undo on Library › Writers put this back." }, { what: (es) => String((es[0]?.metadata as { title?: string; label?: string } | null)?.title ?? (es[0]?.metadata as { label?: string } | null)?.label ?? "An item"), independent: true }),
  );
  if (!done.reversed.length) return { ok: false, message: done.kept[0]?.why ?? "Nothing to put back." };
  return { ok: true, message: `Put back ${items(done.reversed.length)}.${done.kept.length ? ` ${items(done.kept.length)} changed since and stay as they are.` : ""}` };
}
