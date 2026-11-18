import { and, asc, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, withoutReversed, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { fact_requests, fact_stewardship, fact_values, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { count } from "@/lib/format/count";
import { effectiveFacts } from "@/lib/governance/numbers";
import { fanOutFactChanges, statingAnswers } from "@/lib/library/fact-links";

/**
 * D-539. A fact nobody needs, deleted from Library › Facts or by Ask, with Undo.
 *
 * The row goes, with what only it gives meaning to: who keeps it and its values for one RFP or one line of
 * business. Open requests to change it close as dismissed, under the person's name. Every reader of the registry (the number check, gates, Ask,
 * evidence) then simply no longer finds it, so none of them needs to know about deleting.
 *
 * D-551. No check reads the value of a registry row a decision record replaced, so the
 * guards below, which keep the value a name counts at from changing unseen, do not stop it going.
 *
 * A fact is chosen by its name: an overlay row wins over the registry row with the same name (D-009).
 * So the guards read the name, not only the row. While Library answers state any fact of that name,
 * it is not deleted: the number check would stop checking those figures, or check them against another
 * value, without anyone seeing it. The person changes or deletes those answers first. The Certifications
 * fact is what the compliance check compares claims against, so it is never deleted here.
 * When the delete or its Undo changes the value a name counts at, the answers that state it are read
 * again (D-085), as a new value does. RFP answers keep their words and the flags recorded on them, as
 * they do for a deleted Library entry (D-145). Gate evidence already read, past events, and closed
 * requests stay, and read as a fact that is gone.
 *
 * The `fact.deleted` event holds everything that went, so Undo (this turn in Ask, or the page's toast)
 * puts it back exactly, unless a fact with the same id or name exists again by then. The KB import
 * leaves out a fact whose deletion stands (`deletedFactIds`), so the registry file cannot bring it back.
 */

type FactRow = typeof facts_registry.$inferSelect;
type StewardRow = typeof fact_stewardship.$inferSelect;
type ValueRow = typeof fact_values.$inferSelect;
type RequestRow = typeof fact_requests.$inferSelect;

export const FACT_DELETED = "fact.deleted";
export const FACT_RESTORED = "fact.restored";

/** What the deletion event keeps, so Undo puts back exactly what went. */
interface Snapshot {
  fact: FactRow;
  stewardship: StewardRow | null;
  values: ValueRow[];
  requests: RequestRow[];
}

export interface FactDeletePreview {
  fact_id: string;
  label: string;
  value_text: string;
  /** Library answers that state a fact of its name, by id and title; while any do, it is not deleted. */
  stated_by: Array<{ id: string; title: string }>;
  /** What goes with it, each with how many, left out at nought. */
  goes: Array<{ label: string; count: number }>;
  /** The registry row this one replaced, whose value counts for the name once this one goes. */
  uncovers: { fact_id: string; value_text: string } | null;
  /**
   * D-551. The row that counts for the name when it is not this one: this row was replaced (a decision
   * record replaces a registry row of the same name). Deleting it changes no value any check reads.
   */
  replaced_by: { fact_id: string; value_text: string; decision_record: boolean } | null;
}

const factOf = (db: Db, id: string) => db.select().from(facts_registry).where(eq(facts_registry.fact_id, id)).get();

/** What deleting the fact takes with it and what stops it, as the records stand. Null when there is no such fact. */
export function factDeletePreview(db: Db, fact_id: string): FactDeletePreview | null {
  const fact = factOf(db, fact_id);
  if (!fact) return null;
  const s = snapshotOf(db, fact);
  const named = effectiveFacts(db.select().from(facts_registry).all()).find((c) => c.label === fact.label);
  const uncovers = named?.fact.fact_id === fact_id ? named.superseded : null;
  const replaced_by = named && named.fact.fact_id !== fact_id ? { fact_id: named.fact.fact_id, value_text: named.fact.value_text, decision_record: named.fact.source === "demo_overlay" } : null;
  const goes = [
    { label: "who keeps it", count: s.stewardship && (s.stewardship.owner_id || s.stewardship.backup_id) ? 1 : 0 },
    { label: s.values.length === 1 ? "value kept for one RFP or line of business" : "values kept for one RFP or line of business", count: s.values.length },
    { label: s.requests.length === 1 ? "open request to change it (it closes)" : "open requests to change it (they close)", count: s.requests.length },
  ].filter((g) => g.count > 0);
  return {
    fact_id,
    label: fact.label,
    value_text: fact.value_text,
    // Links count under the row that counts for the name. They stop only the delete of that row:
    // a replaced row going leaves the value they are read against as it is (D-551).
    stated_by: named && !replaced_by ? (statingAnswers(db).get(named.fact.fact_id) ?? []) : [],
    goes,
    uncovers: uncovers ? { fact_id: uncovers.fact_id, value_text: uncovers.value_text } : null,
    replaced_by,
  };
}

/** The fact the compliance check compares certification claims against (governance/run.ts). */
const CERTIFICATIONS = "certifications";

/** Why the fact cannot be deleted now, or null when it can. */
export function whyFactStays(p: FactDeletePreview): string | null {
  // The compliance check reads the row that counts (the decision record first), so a replaced row may go (D-551).
  if (p.label.trim().toLowerCase() === CERTIFICATIONS && !p.replaced_by) return "The compliance check reads Certifications in every answer, so it cannot be deleted.";
  const n = p.stated_by.length;
  if (n === 0) return null;
  return `${count(n, "Library answer")} ${n === 1 ? "states" : "state"} ${p.label}. Change or delete ${n === 1 ? "that answer" : "those answers"} first.`;
}

function snapshotOf(db: Db, fact: FactRow): Snapshot {
  return {
    fact,
    stewardship: db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact.fact_id)).get() ?? null,
    values: db.select().from(fact_values).where(eq(fact_values.fact_id, fact.fact_id)).all(),
    requests: db.select().from(fact_requests).where(and(eq(fact_requests.fact_id, fact.fact_id), eq(fact_requests.status, "open"))).all(),
  };
}

export type FactDeleteResult = { ok: true; message: string; batch: string } | { ok: false; message: string };

export function deleteFact(db: Db, principal: Principal, input: { fact_id: string }): FactDeleteResult {
  const p = factDeletePreview(db, input.fact_id);
  if (!p) return { ok: false, message: "That fact is not in the registry any more." };
  const why = whyFactStays(p);
  if (why) return { ok: false, message: why };
  const before = db.select().from(facts_registry).all();
  db.transaction((t) => {
    const tx = txDb(t);
    const s = snapshotOf(tx, factOf(tx, input.fact_id)!);
    const ids = s.requests.map((r) => r.request_id);
    if (ids.length) tx.update(fact_requests).set({ status: "dismissed", decided_by: principal.actor_id, decided_at: new Date().toISOString() }).where(inArray(fact_requests.request_id, ids)).run();
    tx.delete(fact_values).where(eq(fact_values.fact_id, input.fact_id)).run();
    tx.delete(fact_stewardship).where(eq(fact_stewardship.fact_id, input.fact_id)).run();
    tx.delete(facts_registry).where(eq(facts_registry.fact_id, input.fact_id)).run();
    appendEvent(tx, principal, {
      event_type: FACT_DELETED,
      reason: `Deleted ${s.fact.label}.`,
      related_object_type: "fact",
      related_object_id: input.fact_id,
      metadata: { label: s.fact.label, snapshot: s, closed_requests: ids },
    });
  });
  fanOutFactChanges(db, before, { actor_id: principal.actor_id, correlation_id: principal.correlation_id });
  // A replaced row's toast stays short: the value that still counts can be a long list (Certifications).
  const message = p.replaced_by
    ? `Deleted the old ${p.label} row. ${p.replaced_by.decision_record ? "The decision record" : `The other ${p.label} row`} still counts.`
    : `Deleted ${p.label}.${p.uncovers ? ` ${p.label} reads ${p.uncovers.value_text} again, from the registry.` : ""}`;
  return { ok: true, message, batch: principal.correlation_id };
}

const snapshotIn = (e: WorkflowEventRow): Snapshot | null => {
  const s = (e.metadata as { snapshot?: Snapshot } | null)?.snapshot;
  return s && typeof s === "object" && s.fact?.fact_id ? s : null;
};

/** A deleted fact put back as it was, unless a fact with its id or its name exists again. */
const reverseFactDelete: Reverser = (db, e, by) => {
  const s = snapshotIn(e);
  if (!s) return { ok: false, why: "That deletion does not say what the fact was, so it cannot be put back." };
  if (factOf(db, s.fact.fact_id)) return { ok: false, why: `${s.fact.label} is in the registry again, so it stays as it is now.` };
  const name = s.fact.label.toLowerCase();
  const clash = db.select({ label: facts_registry.label, source: facts_registry.source }).from(facts_registry).all().find((f) => f.label.toLowerCase() === name && (f.source === "demo_overlay") === (s.fact.source === "demo_overlay"));
  if (clash) return { ok: false, why: `The registry has a fact named ${clash.label} again, so the deleted one stays deleted.` };
  // A person erased since keeps nobody's name on the fact.
  const known = new Set(db.select({ id: people.person_id }).from(people).all().map((p) => p.id));
  const person = (id: string | null) => (id && known.has(id) ? id : null);
  db.insert(facts_registry).values(s.fact).run();
  if (s.stewardship) db.insert(fact_stewardship).values({ ...s.stewardship, owner_id: person(s.stewardship.owner_id), backup_id: person(s.stewardship.backup_id) }).run();
  if (s.values.length) db.insert(fact_values).values(s.values).run();
  // Requests the deletion closed open again, while nobody has answered them since.
  for (const r of s.requests)
    db.update(fact_requests)
      .set({ status: r.status, decided_by: r.decided_by, decided_at: r.decided_at })
      .where(and(eq(fact_requests.request_id, r.request_id), eq(fact_requests.status, "dismissed"), eq(fact_requests.decided_by, e.actor_id)))
      .run();
  appendEvent(db, by.principal, {
    event_type: FACT_RESTORED,
    reason: by.reason ?? "Undo put back a deleted fact.",
    related_object_type: "fact",
    related_object_id: s.fact.fact_id,
    metadata: { label: s.fact.label, ...reverses(e, by) },
  });
  return { ok: true };
};

export const FACT_DELETE_REVERSERS = { [FACT_DELETED]: reverseFactDelete } satisfies Record<string, Reverser>;

/** The page's Undo on its toast: the deletion that batch made, put back. */
export function undoFactDelete(db: Db, principal: Principal, input: { batch: string }): { ok: boolean; message: string } {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, FACT_DELETED), eq(workflow_events.correlation_id, input.batch)))
    .get() as WorkflowEventRow | undefined;
  if (!e) return { ok: false, message: "Nothing was deleted, so there is nothing to put back." };
  // A deletion still stands while no reversing event names it.
  if (!withoutReversed(eventsOf(db)).some((x) => x.event_id === e.event_id)) return { ok: false, message: "That fact is back already." };
  const by: Reversing = { principal, undoes_turn: input.batch, reason: "Undo on Library › Facts put back a deleted fact." };
  const before = db.select().from(facts_registry).all();
  const r = db.transaction((t) => reverseFactDelete(txDb(t), e, by));
  if (r.ok) fanOutFactChanges(db, before, { actor_id: principal.actor_id, correlation_id: principal.correlation_id });
  return r.ok ? { ok: true, message: `${snapshotIn(e)?.fact.label ?? "The fact"} is back.` } : { ok: false, message: r.why };
}

/** The ids of facts whose deletion stands: deleted, and not put back since. The KB import leaves these out. */
const eventsOf = (db: Db) => db.select().from(workflow_events).where(inArray(workflow_events.event_type, [FACT_DELETED, FACT_RESTORED])).orderBy(asc(workflow_events.sequence)).all();

export function deletedFactIds(db: Db): Set<string> {
  const gone = new Set<string>();
  for (const e of withoutReversed(eventsOf(db))) {
    if (!e.related_object_id) continue;
    if (e.event_type === FACT_DELETED) gone.add(e.related_object_id);
  }
  return gone;
}
