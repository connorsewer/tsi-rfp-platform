import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, withoutReversed, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { fact_certifications, fact_links, fact_requests, fact_section_facts, fact_sections, fact_stewardship, fact_values, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { count } from "@/lib/format/count";
import { factsFor, REGISTRY_SUBJECT } from "@/lib/facts/resolve";
import { extractNumbers } from "@/lib/governance/numbers";
import { CERTIFICATIONS_LABEL } from "@/lib/governance/certifications-fact";
import { fanOutFactChanges, linkNewFact, rereadStandard, statingAnswers } from "@/lib/library/fact-links";
import { certificationStandards, hasCertificationFacts, standardFor } from "./certification";

/**
 * D-539. A fact nobody needs, deleted from Library › Facts or by Ask, with Undo.
 *
 * The row goes, with what only it gives meaning to: who keeps it and its values for one RFP or one line of
 * business. Open requests to change it close as dismissed, under the person's name. Every reader of the registry (the number check, gates, Ask,
 * evidence) then simply no longer finds it, so none of them needs to know about deleting.
 *
 * A fact is chosen by its name: an overlay row wins over the registry row with the same name (D-009).
 * So the guards read the name, not only the row. D-574 (never block, D-545): Library answers that state
 * a fact never stop its deletion. The pane lists them before, and the toast counts them after. Their
 * figures then read as not in the registry, as any figure no fact states; Undo links them again. The
 * Certifications fact is what the compliance check compares claims against, so it is not deleted here.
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
type CertRow = typeof fact_certifications.$inferSelect;

export const FACT_DELETED = "fact.deleted";
export const FACT_RESTORED = "fact.restored";

/** What the deletion event keeps, so Undo puts back exactly what went. */
interface Snapshot {
  fact: FactRow;
  stewardship: StewardRow | null;
  values: ValueRow[];
  requests: RequestRow[];
  /** D-574: the answers' figures linked to its name, so Undo links them again. Missing on older events. */
  links?: Array<{ content_item_id: string; mention: string; claim_text: string }>;
  /** D-553: the standard and status of a certification fact, TSI's (U.S.). Older snapshots have none. */
  certification?: CertRow | null;
  /** D-602: every company's position on it, TSI's included. Older snapshots have only `certification`. */
  certifications?: CertRow[];
  /** D-637: the section it sat in. Older snapshots have none. */
  section_id?: string | null;
}

export interface FactDeletePreview {
  fact_id: string;
  label: string;
  value_text: string;
  /** Library answers that state a fact of its name, by id and title; listed before a delete, never a stop (D-574). */
  stated_by: Array<{ id: string; title: string }>;
  /** What goes with it, each with how many, left out at nought. */
  goes: Array<{ label: string; count: number }>;
  /** Whether another row of the same name stays, so the name still counts once this row goes. */
  name_stays: boolean;
  /** The registry row this one replaced, whose value counts for the name once this one goes. */
  uncovers: { fact_id: string; value_text: string } | null;
  /** D-553 M3: what the certification check does once a certification fact goes, in one plain line. */
  check_after: string | null;
  /** The old one-line Certifications list, while it is what the check reads. */
  check_reads_it: boolean;
}

const factOf = (db: Db, id: string) => db.select().from(facts_registry).where(eq(facts_registry.fact_id, id)).get();

/** What deleting the fact takes with it and what stops it, as the records stand. Null when there is no such fact. */
export function factDeletePreview(db: Db, fact_id: string): FactDeletePreview | null {
  const fact = factOf(db, fact_id);
  if (!fact) return null;
  const s = snapshotOf(db, fact);
  const named = factsFor(db, REGISTRY_SUBJECT).find((c) => c.label === fact.label);
  const uncovers = named?.fact.fact_id === fact_id ? named.superseded : null;
  const goes = [
    { label: "who keeps it", count: s.stewardship && (s.stewardship.owner_id || s.stewardship.backup_id) ? 1 : 0 },
    { label: s.values.length === 1 ? "value kept for one RFP, line of business or company" : "values kept for one RFP, line of business or company", count: s.values.length },
    { label: s.requests.length === 1 ? "open request to change it (it closes)" : "open requests to change it (they close)", count: s.requests.length },
  ].filter((g) => g.count > 0);
  return {
    fact_id,
    label: fact.label,
    value_text: fact.value_text,
    // Links count under the row that counts for the name, whichever row of that name goes.
    stated_by: named ? (statingAnswers(db).get(named.fact.fact_id) ?? []) : [],
    goes,
    name_stays: db.select({ id: facts_registry.fact_id }).from(facts_registry).where(eq(facts_registry.label, fact.label)).all().some((r) => r.id !== fact_id),
    uncovers: uncovers ? { fact_id: uncovers.fact_id, value_text: uncovers.value_text } : null,
    check_after: s.certifications?.length ? checkAfter(s.certifications[0].standard, certificationStandards(db).size === 1) : null,
    check_reads_it: fact.label.trim().toLowerCase() === CERTIFICATIONS_LABEL.toLowerCase() && !hasCertificationFacts(db),
  };
}

/** What the check does about a standard once its fact is gone: the catalogue's safe default, or ask Compliance. */
function checkAfter(key: string, last: boolean): string {
  const standard = standardFor(key);
  const name = standard?.name ?? key;
  const fallback = standard?.default_status;
  // The last one gone: the check reads the old one-line Certifications list again.
  const back = last ? " This is the last certification fact, so the old Certifications list counts again." : "";
  if (fallback === "not_held") return `After this, Signet treats ${name} as not held, and flags any claim of it.${back}`;
  if (fallback === "aligned") return `After this, Signet treats ${name} as aligned, not certified, and flags any claim that TSI holds it.${back}`;
  return `After this, Signet flags any mention of ${name} for Compliance to confirm.${back}`;
}


/** Why the fact cannot be deleted, or null when it can. Only the one-line Certifications list stays while no certification fact replaces it (D-553). */
export function whyFactStays(p: FactDeletePreview): string | null {
  return p.check_reads_it ? "The compliance check reads Certifications in every answer, so it cannot be deleted." : null;
}

/** D-574: what deleting does to the answers that state it, said before. Null when none do, or another row of the name still counts. */
export function statedWords(p: Pick<FactDeletePreview, "stated_by" | "name_stays">): string | null {
  const n = p.stated_by.length;
  if (!n || p.name_stays) return null;
  return `Stated in ${count(n, "Library answer")}. Signet checks this figure in ${n === 1 ? "it" : "them"}.`;
}

/** The figures answers link to any fact of this name, as the number check read them. */
function linksOfName(db: Db, label: string): NonNullable<Snapshot["links"]> {
  const ids = db.select({ id: facts_registry.fact_id }).from(facts_registry).where(eq(facts_registry.label, label)).all().map((r) => r.id);
  if (!ids.length) return [];
  return db.select({ content_item_id: fact_links.content_item_id, mention: fact_links.mention, claim_text: fact_links.claim_text }).from(fact_links).where(inArray(fact_links.fact_id, ids)).all();
}

function certificationsOf(db: Db, fact_id: string): Pick<Snapshot, "certification" | "certifications"> {
  const rows = db.select().from(fact_certifications).where(eq(fact_certifications.fact_id, fact_id)).all();
  return { certification: rows.find((r) => r.company === "TSI") ?? null, certifications: rows };
}

function snapshotOf(db: Db, fact: FactRow): Snapshot {
  return {
    fact,
    stewardship: db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact.fact_id)).get() ?? null,
    values: db.select().from(fact_values).where(eq(fact_values.fact_id, fact.fact_id)).all(),
    requests: db.select().from(fact_requests).where(and(eq(fact_requests.fact_id, fact.fact_id), eq(fact_requests.status, "open"))).all(),
    ...certificationsOf(db, fact.fact_id),
    section_id: db.select({ id: fact_section_facts.section_id }).from(fact_section_facts).where(eq(fact_section_facts.fact_id, fact.fact_id)).get()?.id ?? null,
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
    // The links go when the name does; Undo links them again. A row that uncovers another keeps its name, so its links are reread instead.
    if (!p.name_stays) s.links = linksOfName(tx, s.fact.label);
    const ids = s.requests.map((r) => r.request_id);
    if (ids.length) tx.update(fact_requests).set({ status: "dismissed", decided_by: principal.actor_id, decided_at: new Date().toISOString() }).where(inArray(fact_requests.request_id, ids)).run();
    tx.delete(fact_values).where(eq(fact_values.fact_id, input.fact_id)).run();
    tx.delete(fact_stewardship).where(eq(fact_stewardship.fact_id, input.fact_id)).run();
    tx.delete(fact_certifications).where(eq(fact_certifications.fact_id, input.fact_id)).run();
    tx.delete(fact_section_facts).where(eq(fact_section_facts.fact_id, input.fact_id)).run();
    tx.delete(facts_registry).where(eq(facts_registry.fact_id, input.fact_id)).run();
    appendEvent(tx, principal, {
      event_type: FACT_DELETED,
      reason: `Deleted ${s.fact.label}.`,
      related_object_type: "fact",
      related_object_id: input.fact_id,
      metadata: { label: s.fact.label, snapshot: s, closed_requests: ids },
    });
  });
  const reports = fanOutFactChanges(db, before, { actor_id: principal.actor_id, correlation_id: principal.correlation_id });
  const back = p.uncovers ? ` ${p.label} reads ${p.uncovers.value_text} again, from the registry.` : "";
  const flagged = reports.find((r) => r.label === p.label && r.to === null)?.answers ?? 0;
  const check = flagged ? ` Signet no longer checks it in ${count(flagged, "Library answer")}.` : "";
  return { ok: true, message: `Deleted ${p.label}.${back}${check}`, batch: principal.correlation_id };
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
  // D-574: whether its name was gone, so the figures flagged when it went are linked again.
  const nameWasGone = !db.select({ id: facts_registry.fact_id }).from(facts_registry).where(eq(facts_registry.label, s.fact.label)).get();
  // A person erased since keeps nobody's name on the fact.
  const known = new Set(db.select({ id: people.person_id }).from(people).all().map((p) => p.id));
  const person = (id: string | null) => (id && known.has(id) ? id : null);
  const before = db.select().from(facts_registry).all();
  db.insert(facts_registry).values(s.fact).run();
  if (s.stewardship) db.insert(fact_stewardship).values({ ...s.stewardship, owner_id: person(s.stewardship.owner_id), backup_id: person(s.stewardship.backup_id), writer_id: person(s.stewardship.writer_id ?? null) }).run();
  if (s.values.length) db.insert(fact_values).values(s.values).run();
  // D-637: back in its section, while the section is still there.
  if (s.section_id && db.select({ id: fact_sections.section_id }).from(fact_sections).where(eq(fact_sections.section_id, s.section_id)).get()) db.insert(fact_section_facts).values({ fact_id: s.fact.fact_id, section_id: s.section_id }).run();
  const relinked = nameWasGone && s.links?.length ? relinkFact(db, s.fact, s.links) : null;
  // A certification comes back only while no other fact has taken its standard since, each company's position with it (D-602).
  const certs = s.certifications ?? (s.certification ? [s.certification] : []);
  const standardTaken = !!certs[0] && !!db.select({ id: fact_certifications.fact_id }).from(fact_certifications).where(eq(fact_certifications.standard, certs[0].standard)).get();
  if (certs.length && !standardTaken) db.insert(fact_certifications).values(certs).run();
  const mention = certs.length && !standardTaken ? standardFor(certs[0].standard)?.mention : undefined;
  if (mention) rereadStandard(db, mention);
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
    metadata: { label: s.fact.label, ...(relinked ? { relinked } : {}), ...(standardTaken ? { certification_taken: true } : {}), ...reverses(e, by) },
  });
  // The delete's reading of the answers (D-085) is read again against the fact put back, and that reading reverses it (D-580).
  const read = db.select().from(workflow_events).where(and(eq(workflow_events.correlation_id, e.correlation_id), eq(workflow_events.event_type, "library.facts_changed"))).get() as WorkflowEventRow | undefined;
  if (read && nameWasGone) {
    // Its name was gone, so the reading unlinked the answers; linking them again above is that reading's reverse.
    appendEvent(db, by.principal, {
      event_type: "library.facts_changed",
      reason: by.reason ?? UNDID,
      related_object_type: "fact",
      related_object_id: read.related_object_id,
      metadata: { label: s.fact.label, ...(relinked ?? { answers: 0, changed: 0 }), ...reverses(read, by) },
    });
  } else if (read) fanOutFactChanges(db, before, { actor_id: by.principal.actor_id, undoes: reverses(read, by) });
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
  const r = db.transaction((t) => reverseFactDelete(txDb(t), e, by));
  if (!r.ok) return { ok: false, message: r.why };
  const back = db.select().from(workflow_events).where(and(eq(workflow_events.event_type, FACT_RESTORED), eq(workflow_events.related_object_id, e.related_object_id ?? ""))).orderBy(desc(workflow_events.sequence)).get();
  const meta = back?.metadata as { relinked?: { answers: number; changed: number }; certification_taken?: boolean } | null;
  const relinked = meta?.relinked;
  // D-574: an answer whose words changed since keeps its own read; the facts check reads it again later.
  const changed = relinked?.changed ? ` ${count(relinked.changed, "answer")} changed since and ${relinked.changed === 1 ? "is" : "are"} checked at the next facts check.` : "";
  // D-553: another fact took its standard while it was gone, so it comes back as an ordinary fact.
  const taken = meta?.certification_taken ? " Another fact now holds that certification, so this one is back as a plain fact and the check reads the other." : "";
  return { ok: true, message: `${snapshotIn(e)?.fact.label ?? "The fact"} is back.${taken}${changed}` };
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

/**
 * D-574: the figures a deletion stopped checking, linked again to the fact put back, with no model call.
 * An answer whose words changed since is left to the next facts check (`changed`); one retired or deleted since is not counted.
 */
function relinkFact(db: Db, fact: FactRow, links: NonNullable<Snapshot["links"]>): { answers: number; changed: number } {
  const mentions = links.flatMap((l) => {
    const m = extractNumbers(l.mention)[0];
    return m ? [{ content_item_id: l.content_item_id, mention: { ...m, context: l.claim_text } }] : [];
  });
  if (!mentions.length) return { answers: 0, changed: 0 };
  const { answers, changed } = linkNewFact(db, fact, mentions);
  return { answers, changed };
}

/**
 * D-553, Design MUST 5: a deleted certification stays one press from coming back after its toast has
 * gone. The Certifications group lists each whose deletion stands, newest first, with Put back.
 */
export function deletedCertifications(db: Db): Array<{ batch: string; name: string; at: string; by: string }> {
  return withoutReversed(eventsOf(db))
    .filter((e) => e.event_type === FACT_DELETED)
    .flatMap((e) => {
      const s = snapshotIn(e as WorkflowEventRow);
      return s?.certification || s?.certifications?.length ? [{ batch: e.correlation_id, name: s.fact.label, at: e.event_at, by: e.actor_id }] : [];
    })
    .reverse();
}
