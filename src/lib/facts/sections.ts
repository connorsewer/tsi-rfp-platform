import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { fact_certifications, fact_section_facts, fact_sections, facts_registry, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { CERTIFICATIONS_LABEL } from "@/lib/governance/certifications-fact";
import { count } from "@/lib/format/count";

/**
 * D-637. Sections on Library › Facts: headings the team makes, in their order, each holding the facts placed in it.
 * A fact sits in at most one section (the key of `fact_section_facts`); a fact in none reads under Other facts.
 * Certifications keep their own group and are never placed. Removing a section never deletes a fact. Every act
 * writes one event a reverser takes back (`FACT_SECTION_REVERSERS`), for Undo on the page and Undo this turn in Ask.
 */

export const NAME_MAX = 60;
/** How many facts one move takes. */
export const PLACE_MAX = 500;
export const CERTIFICATIONS_KEEP_THEIR_GROUP = "Certifications keep their own group, so they are not put in a section.";

type Said = { ok: boolean; message: string };
type Row = typeof fact_sections.$inferSelect;

export interface FactSection {
  section_id: string;
  name: string;
  position: number;
  fact_ids: string[];
}

/** Every section in order, with the facts in it. */
export function factSections(db: Db): FactSection[] {
  // Only facts that still exist: the import owns facts_registry, so a placement has no foreign key to it.
  const placed = db.select({ fact_id: fact_section_facts.fact_id, section_id: fact_section_facts.section_id }).from(fact_section_facts).innerJoin(facts_registry, eq(facts_registry.fact_id, fact_section_facts.fact_id)).all();
  return ordered(db).map((s) => ({ section_id: s.section_id, name: s.name, position: s.position, fact_ids: placed.filter((p) => p.section_id === s.section_id).map((p) => p.fact_id) }));
}

/** The section a fact sits in, or null. */
export function sectionOf(db: Db, fact_id: string): { section_id: string; name: string } | null {
  const r = db.select({ section_id: fact_sections.section_id, name: fact_sections.name }).from(fact_section_facts).innerJoin(fact_sections, eq(fact_sections.section_id, fact_section_facts.section_id)).where(eq(fact_section_facts.fact_id, fact_id)).get();
  return r ?? null;
}

const ordered = (db: Db): Row[] => db.select().from(fact_sections).orderBy(asc(fact_sections.position), asc(fact_sections.created_at)).all();

export interface FactSectionChoice {
  current: string | null;
  names: string[];
}

/** D-637: a fact's panel's Section picker: where it is and where it can go. Null for a certification, which is never placed. */
export function sectionChoice(db: Db, fact_id: string): FactSectionChoice | null {
  const f = db.select({ fact_id: facts_registry.fact_id, label: facts_registry.label }).from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get();
  if (!f || isCertification(db, f)) return null;
  return { current: sectionOf(db, fact_id)?.name ?? null, names: ordered(db).map((s) => s.name) };
}

/** One space between words, no space at the ends. */
export const cleanName = (name: string) => name.replace(/\s+/g, " ").trim();

/** The section with this name, matched without case. */
export function sectionNamed(db: Db, name: string): Row | undefined {
  const n = cleanName(name);
  if (!n) return undefined;
  return db.select().from(fact_sections).where(sql`${fact_sections.name} = ${n} COLLATE NOCASE`).get();
}

function nameRefusal(db: Db, name: string, except?: string): string | null {
  const n = cleanName(name);
  if (!n) return "Give the section a name.";
  if (n.length > NAME_MAX) return `A section name is at most ${NAME_MAX} characters.`;
  if (n.toLowerCase() === CERTIFICATIONS_LABEL.toLowerCase() || n.toLowerCase() === "other facts") return `“${n}” is already a group on Facts. Choose another name.`;
  const taken = sectionNamed(db, n);
  if (taken && taken.section_id !== except) return `There is already a section named “${taken.name}”.`;
  return null;
}

const missing = (name: string) => `There is no section named “${cleanName(name)}”.`;

/** The sections' order, 1 to n with no gaps, as the list of ids gives it. */
function writeOrder(db: Db, ids: readonly string[]) {
  ids.forEach((id, i) => db.update(fact_sections).set({ position: i + 1 }).where(eq(fact_sections.section_id, id)).run());
}

const isCertification = (db: Db, fact: { fact_id: string; label: string }) =>
  fact.label === CERTIFICATIONS_LABEL || !!db.select({ id: fact_certifications.fact_id }).from(fact_certifications).where(eq(fact_certifications.fact_id, fact.fact_id)).get();

// --- Previews: what an act would do, or why it cannot. The acts run these checks again. ---

export function addRefusal(db: Db, i: { name: string }): string | null {
  return nameRefusal(db, i.name);
}

export function renameRefusal(db: Db, i: { section: string; name: string }): string | null {
  const s = sectionNamed(db, i.section);
  if (!s) return missing(i.section);
  if (cleanName(i.name) === s.name) return `The section is already named “${s.name}”.`;
  return nameRefusal(db, i.name, s.section_id);
}

export function reorderRefusal(db: Db, i: { section: string; position: number }): string | null {
  const s = sectionNamed(db, i.section);
  if (!s) return missing(i.section);
  const n = ordered(db).length;
  if (!Number.isInteger(i.position) || i.position < 1 || i.position > n) return n === 1 ? "There is only one section." : `Choose a place from 1 to ${n}.`;
  if (ordered(db).findIndex((x) => x.section_id === s.section_id) + 1 === i.position) return `“${s.name}” is already in that place.`;
  return null;
}

/** The facts a move would take, and the ones it leaves (not found, a certification, already there). */
export function placePlan(db: Db, i: { fact_ids: readonly string[]; section: string | null }) {
  const to = i.section === null ? null : sectionNamed(db, i.section);
  if (i.section !== null && !to) return { refused: missing(i.section) } as const;
  const ids = [...new Set(i.fact_ids)];
  if (!ids.length) return { refused: "Choose at least one fact." } as const;
  if (ids.length > PLACE_MAX) return { refused: `Move at most ${count(PLACE_MAX, "fact")} at a time.` } as const;
  const facts = db.select({ fact_id: facts_registry.fact_id, label: facts_registry.label }).from(facts_registry).where(inArray(facts_registry.fact_id, ids)).all();
  const now = new Map(db.select().from(fact_section_facts).where(inArray(fact_section_facts.fact_id, ids)).all().map((p) => [p.fact_id, p.section_id] as const));
  const certs = facts.filter((f) => isCertification(db, f));
  const moves = facts.filter((f) => !certs.includes(f) && (now.get(f.fact_id) ?? null) !== (to?.section_id ?? null)).map((f) => ({ fact_id: f.fact_id, label: f.label, from: now.get(f.fact_id) ?? null }));
  if (!moves.length) {
    if (certs.length === facts.length && certs.length) return { refused: CERTIFICATIONS_KEEP_THEIR_GROUP } as const;
    if (!facts.length) return { refused: "No registry fact with these ids." } as const;
    return { refused: to ? `${facts.length === 1 ? "That fact is" : "Those facts are"} already in “${to.name}”.` : `${facts.length === 1 ? "That fact is" : "Those facts are"} in no section already.` } as const;
  }
  return { to, moves, certifications: certs.length, unknown: ids.length - facts.length } as const;
}

// --- Acts ---

/** One act's writes and its event land together or not at all. */
const inTx = (db: Db, write: (tx: Db) => void) => db.transaction((t) => write(txDb(t)));

export function addSection(db: Db, principal: Principal, i: { name: string }): Said & { section_id?: string } {
  const why = addRefusal(db, i);
  if (why) return { ok: false, message: why };
  const name = cleanName(i.name);
  const position = ordered(db).length + 1;
  const section_id = crypto.randomUUID();
  inTx(db, (tx) => {
    tx.insert(fact_sections).values({ section_id, name, position }).run();
    appendEvent(tx, principal, { event_type: "fact.section_added", related_object_type: "fact_section", related_object_id: section_id, metadata: { section_id, name, position } });
  });
  return { ok: true, message: `Section “${name}” added.`, section_id };
}

export function renameSection(db: Db, principal: Principal, i: { section: string; name: string }): Said {
  const why = renameRefusal(db, i);
  if (why) return { ok: false, message: why };
  const s = sectionNamed(db, i.section)!;
  const name = cleanName(i.name);
  inTx(db, (tx) => {
    tx.update(fact_sections).set({ name }).where(eq(fact_sections.section_id, s.section_id)).run();
    appendEvent(tx, principal, { event_type: "fact.section_renamed", related_object_type: "fact_section", related_object_id: s.section_id, metadata: { section_id: s.section_id, from: s.name, to: name } });
  });
  return { ok: true, message: `“${s.name}” is now “${name}”.` };
}

export function reorderSection(db: Db, principal: Principal, i: { section: string; position: number }): Said {
  const why = reorderRefusal(db, i);
  if (why) return { ok: false, message: why };
  const s = sectionNamed(db, i.section)!;
  const before = ordered(db).map((x) => x.section_id);
  const after = before.filter((id) => id !== s.section_id);
  after.splice(i.position - 1, 0, s.section_id);
  inTx(db, (tx) => {
    writeOrder(tx, after);
    appendEvent(tx, principal, { event_type: "fact.section_reordered", related_object_type: "fact_section", related_object_id: s.section_id, metadata: { section_id: s.section_id, name: s.name, before, after } });
  });
  return { ok: true, message: `“${s.name}” moved.` };
}

export function removeSection(db: Db, principal: Principal, i: { section: string }): Said {
  const s = sectionNamed(db, i.section);
  if (!s) return { ok: false, message: missing(i.section) };
  const placed = db.select({ fact_id: fact_section_facts.fact_id, placed_at: fact_section_facts.placed_at }).from(fact_section_facts).innerJoin(facts_registry, eq(facts_registry.fact_id, fact_section_facts.fact_id)).where(eq(fact_section_facts.section_id, s.section_id)).all();
  const fact_ids = placed.map((r) => r.fact_id);
  const order = ordered(db).map((x) => x.section_id);
  inTx(db, (tx) => {
    tx.delete(fact_section_facts).where(eq(fact_section_facts.section_id, s.section_id)).run();
    tx.delete(fact_sections).where(eq(fact_sections.section_id, s.section_id)).run();
    writeOrder(tx, order.filter((id) => id !== s.section_id));
    appendEvent(tx, principal, { event_type: "fact.section_removed", related_object_type: "fact_section", related_object_id: s.section_id, metadata: { section_id: s.section_id, name: s.name, position: order.indexOf(s.section_id) + 1, created_at: s.created_at, fact_ids, placed } });
  });
  return { ok: true, message: fact_ids.length ? `Removed ${s.name}. Its ${count(fact_ids.length, "fact")} ${fact_ids.length === 1 ? "is" : "are"} in Other facts.` : `Removed ${s.name}.` };
}

export function placeFacts(db: Db, principal: Principal, i: { fact_ids: readonly string[]; section: string | null }): Said {
  const plan = placePlan(db, i);
  if ("refused" in plan) return { ok: false, message: plan.refused! };
  const { to, moves } = plan;
  inTx(db, (tx) => {
    for (const m of moves) {
      if (to) tx.insert(fact_section_facts).values({ fact_id: m.fact_id, section_id: to.section_id }).onConflictDoUpdate({ target: fact_section_facts.fact_id, set: { section_id: to.section_id, placed_at: new Date().toISOString() } }).run();
      else tx.delete(fact_section_facts).where(eq(fact_section_facts.fact_id, m.fact_id)).run();
    }
    appendEvent(tx, principal, {
      event_type: "fact.facts_placed",
      related_object_type: "fact_section",
      related_object_id: to?.section_id ?? null,
      metadata: { section_id: to?.section_id ?? null, name: to?.name ?? null, moves: moves.map((m) => ({ fact_id: m.fact_id, label: m.label, from: m.from })) },
    });
  });
  const what = moves.length === 1 ? `“${moves[0].label}”` : count(moves.length, "fact");
  const left = plan.certifications ? ` ${CERTIFICATIONS_KEEP_THEIR_GROUP}` : "";
  return { ok: true, message: to ? `Moved ${what} to ${to.name}.${left}` : `Moved ${what} to Other facts.${left}` };
}

// --- Undo ---

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const sectionById = (db: Db, id: unknown) => (typeof id === "string" ? db.select().from(fact_sections).where(eq(fact_sections.section_id, id)).get() : undefined);
const changed = (name: unknown) => ({ ok: false as const, why: `The section “${String(name)}” has changed since, so it stays as it is now.` });

const reverseAdded: Reverser = (db, e, by) => {
  const m = meta(e);
  const s = sectionById(db, m.section_id);
  if (!s) return { ok: false, why: `The section “${String(m.name)}” is gone already.` };
  if (db.select({ id: fact_section_facts.fact_id }).from(fact_section_facts).where(eq(fact_section_facts.section_id, s.section_id)).get())
    return { ok: false, why: `The section “${s.name}” has facts in it now, so it stays. Remove it to put them under Other facts.` };
  const order = ordered(db).map((x) => x.section_id);
  db.delete(fact_sections).where(eq(fact_sections.section_id, s.section_id)).run();
  writeOrder(db, order.filter((id) => id !== s.section_id));
  appendEvent(db, by.principal, { event_type: "fact.section_removed", reason: by.reason, related_object_type: "fact_section", related_object_id: s.section_id, metadata: { section_id: s.section_id, name: s.name, position: order.indexOf(s.section_id) + 1, created_at: s.created_at, fact_ids: [], ...reverses(e, by) } });
  return { ok: true };
};

const reverseRenamed: Reverser = (db, e, by) => {
  const m = meta(e);
  const s = sectionById(db, m.section_id);
  if (!s || s.name !== m.to) return changed(m.to);
  const taken = sectionNamed(db, String(m.from));
  if (taken && taken.section_id !== s.section_id) return { ok: false, why: `A section named ${taken.name} exists now. Rename it, then Undo.` };
  db.update(fact_sections).set({ name: String(m.from) }).where(eq(fact_sections.section_id, s.section_id)).run();
  appendEvent(db, by.principal, { event_type: "fact.section_renamed", reason: by.reason, related_object_type: "fact_section", related_object_id: s.section_id, metadata: { section_id: s.section_id, from: m.to, to: m.from, ...reverses(e, by) } });
  return { ok: true };
};

const reverseReordered: Reverser = (db, e, by) => {
  const m = meta(e) as { section_id?: string; name?: string; before?: string[]; after?: string[] };
  const now = ordered(db).map((x) => x.section_id);
  if (!m.before || !m.after || now.join() !== m.after.join()) return { ok: false, why: `The order of the sections has changed since, so it stays as it is now.` };
  writeOrder(db, m.before);
  appendEvent(db, by.principal, { event_type: "fact.section_reordered", reason: by.reason, related_object_type: "fact_section", related_object_id: m.section_id ?? null, metadata: { section_id: m.section_id, name: m.name, before: m.after, after: m.before, ...reverses(e, by) } });
  return { ok: true };
};

const reverseRemoved: Reverser = (db, e, by) => {
  const m = meta(e) as { section_id: string; name: string; position: number; created_at?: string; fact_ids?: string[]; placed?: Array<{ fact_id: string; placed_at: string }> };
  if (sectionById(db, m.section_id)) return { ok: false, why: `The section “${m.name}” is back already.` };
  const taken = sectionNamed(db, m.name);
  if (taken) return { ok: false, why: `A section named ${taken.name} exists now. Rename it, then Undo.` };
  const order = ordered(db).map((x) => x.section_id);
  db.insert(fact_sections).values({ section_id: m.section_id, name: m.name, position: order.length + 1, ...(m.created_at ? { created_at: m.created_at } : {}) }).run();
  order.splice(Math.min(Math.max(m.position - 1, 0), order.length), 0, m.section_id);
  writeOrder(db, order);
  // A fact comes back while it still exists and nobody has put it in another section since.
  const ids = m.fact_ids ?? [];
  const exists = new Set(ids.length ? db.select({ id: facts_registry.fact_id }).from(facts_registry).where(inArray(facts_registry.fact_id, ids)).all().map((r) => r.id) : []);
  const placed = new Set(ids.length ? db.select({ id: fact_section_facts.fact_id }).from(fact_section_facts).where(inArray(fact_section_facts.fact_id, ids)).all().map((r) => r.id) : []);
  const back = ids.filter((id) => exists.has(id) && !placed.has(id));
  const when = new Map((m.placed ?? []).map((p) => [p.fact_id, p.placed_at] as const));
  for (const fact_id of back) db.insert(fact_section_facts).values({ fact_id, section_id: m.section_id, ...(when.get(fact_id) ? { placed_at: when.get(fact_id) } : {}) }).run();
  appendEvent(db, by.principal, { event_type: "fact.section_added", reason: by.reason, related_object_type: "fact_section", related_object_id: m.section_id, metadata: { section_id: m.section_id, name: m.name, position: m.position, fact_ids: back, ...reverses(e, by) } });
  return { ok: true };
};

const reversePlaced: Reverser = (db, e, by) => {
  const m = meta(e) as { section_id: string | null; name: string | null; moves?: Array<{ fact_id: string; label: string; from: string | null }> };
  const moves = m.moves ?? [];
  const now = new Map(moves.length ? db.select().from(fact_section_facts).where(inArray(fact_section_facts.fact_id, moves.map((x) => x.fact_id))).all().map((p) => [p.fact_id, p.section_id] as const) : []);
  // Only the facts still where this move put them go back; one moved again since stays.
  const still = moves.filter((x) => (now.get(x.fact_id) ?? null) === m.section_id);
  if (!still.length) return { ok: false, why: moves.length === 1 ? `“${moves[0].label}” has moved since, so it stays where it is now.` : "Those facts have moved since, so they stay where they are now." };
  const back: Array<{ fact_id: string; label: string; from: string | null }> = [];
  for (const x of still) {
    const from = x.from && sectionById(db, x.from) ? x.from : null;
    if (from) db.insert(fact_section_facts).values({ fact_id: x.fact_id, section_id: from }).onConflictDoUpdate({ target: fact_section_facts.fact_id, set: { section_id: from, placed_at: new Date().toISOString() } }).run();
    else db.delete(fact_section_facts).where(eq(fact_section_facts.fact_id, x.fact_id)).run();
    back.push({ fact_id: x.fact_id, label: x.label, from: m.section_id });
  }
  appendEvent(db, by.principal, { event_type: "fact.facts_placed", reason: by.reason, related_object_type: "fact_section", related_object_id: m.section_id, metadata: { section_id: null, name: null, moves: back, put_back: true, ...reverses(e, by) } });
  return { ok: true };
};

// A reversing event is taken back by nothing: its metadata says what came back, not a move to undo.
for (const r of [reverseAdded, reverseRenamed, reverseReordered, reverseRemoved, reversePlaced]) r.takes = (e) => typeof meta(e).reverses !== "string";

export const FACT_SECTION_TYPES = ["fact.section_added", "fact.section_renamed", "fact.section_reordered", "fact.section_removed", "fact.facts_placed"] as const;

export const FACT_SECTION_REVERSERS = {
  "fact.section_added": reverseAdded,
  "fact.section_renamed": reverseRenamed,
  "fact.section_reordered": reverseReordered,
  "fact.section_removed": reverseRemoved,
  "fact.facts_placed": reversePlaced,
} satisfies Record<string, Reverser>;

/** Undo on Library › Facts's toast: what one press (`batch`, its correlation id) did to sections comes back, newest change first. */
export function undoSectionBatch(db: Db, principal: Principal, i: { batch: string }): Said {
  const all = db.select().from(workflow_events).where(and(inArray(workflow_events.event_type, [...FACT_SECTION_TYPES]), eq(workflow_events.correlation_id, i.batch))).orderBy(desc(workflow_events.sequence)).all() as WorkflowEventRow[];
  const own = all.filter((e) => typeof meta(e).reverses !== "string");
  if (!own.length) return { ok: false, message: "There is nothing to undo." };
  const done = new Set(db.select({ m: workflow_events.metadata }).from(workflow_events).where(and(inArray(workflow_events.event_type, [...FACT_SECTION_TYPES]), sql`json_extract(${workflow_events.metadata}, '$.undoes_turn') = ${i.batch}`)).all().map((r) => (r.m as { reverses?: string } | null)?.reverses));
  const open = withoutReversed(own).filter((e) => !done.has(e.event_id));
  if (!open.length) return { ok: false, message: "That is undone already." };
  const by = { principal, undoes_turn: i.batch, reason: "Undo on Library › Facts put this back." };
  try {
    inTx(db, (tx) => {
      for (const e of open) {
        const r = FACT_SECTION_REVERSERS[e.event_type as (typeof FACT_SECTION_TYPES)[number]](tx, e, by);
        // A throw rolls the whole press back; a plain return would commit the reversals before it.
        if (!r.ok) throw new Stays(r.why);
      }
    });
  } catch (err) {
    if (err instanceof Stays) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, message: "Put back as it was." };
}

class Stays extends Error {}
