import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { deliverables, outline_items, requirement_links, requirements } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { onMatrix } from "@/lib/export/matrix";
import { DOCUMENT_FORMAT } from "@/lib/export/format/format";
import { count } from "@/lib/format/count";
import { DELIVERABLE_KINDS, FIXED_PART_TYPES, FORMATTED_KINDS, OUTLINE_ITEM_KINDS } from "./kinds";
import { NARRATIVE_NAME, outlineStored, ROWS_ACTOR, rowIds, rowOutline } from "./outline";

/**
 * D-573. Changes to a response outline, many in one step: all of them or none, and one Undo takes
 * the step back. A person's page, Ask and Signet's proposal (stage 4, as `extract.outline`) all
 * change an outline here. The first change to an RFP's outline stores the one read from its rows,
 * under the same ids, so a change can name any item it was shown. Nothing here moves, joins or
 * rewords an RFP row: an answer's covers are its question's compliance matrix links (D-298).
 */

/** At most this many changes in one step: a whole proposed outline for a long RFP, with room to spare. */
export const OPS_MOST = 3000;

/** An item or a deliverable: one this step adds, by the key it gave, or one already there, by its id. */
const ref = z.union([z.object({ key: z.string().min(1) }).strict(), z.object({ id: z.string().min(1) }).strict()]);
export type Ref = z.infer<typeof ref>;

const rowIdList = z.array(z.string().min(1)).max(1000);

export const OUTLINE_OP = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_deliverable"), key: z.string().min(1), kind: z.enum(DELIVERABLE_KINDS), name: z.string().trim().min(1).max(200), source_package_item_id: z.string().min(1).nullish(), format: DOCUMENT_FORMAT.nullish() }),
  /** D-575: a document's name, or its own format; a null format takes the RFP's again. */
  z.object({ op: z.literal("set_deliverable"), deliverable: ref, name: z.string().trim().min(1).max(200).optional(), format: DOCUMENT_FORMAT.nullish() }),
  z.object({
    op: z.literal("add"),
    key: z.string().min(1),
    deliverable: ref,
    parent: ref.nullable(),
    position: z.number().int().min(0),
    kind: z.enum(OUTLINE_ITEM_KINDS),
    words: z.string().max(20_000),
    label: z.string().max(100).nullish(),
    print_words: z.boolean().optional(),
    fixed_type: z.enum(FIXED_PART_TYPES).nullish(),
    /** An answer's question, which holds its draft; with none given, the first question it covers. */
    requirement_id: z.string().min(1).nullish(),
    covers: rowIdList.optional(),
  }),
  z.object({ op: z.literal("move"), item: ref, parent: ref.nullable(), position: z.number().int().min(0), deliverable: ref.optional() }),
  z.object({
    op: z.literal("set"),
    item: ref,
    kind: z.enum(OUTLINE_ITEM_KINDS).optional(),
    words: z.string().max(20_000).optional(),
    label: z.string().max(100).nullish(),
    print_words: z.boolean().optional(),
    fixed_type: z.enum(FIXED_PART_TYPES).nullish(),
  }),
  z.object({ op: z.literal("cover"), item: ref, requirement_ids: rowIdList.min(1) }),
  z.object({ op: z.literal("uncover"), item: ref, requirement_ids: rowIdList.min(1) }),
  z.object({ op: z.literal("remove"), item: ref }),
  z.object({ op: z.literal("remove_deliverable"), deliverable: ref }),
]);
export type OutlineOp = z.infer<typeof OUTLINE_OP>;

export interface OutlineChange {
  rfp_id: string;
  ops: OutlineOp[];
}

export type OutlineResult = { ok: boolean; message: string; ids: Record<string, string> };

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type ItemRow = Mutable<typeof outline_items.$inferSelect>;
type DeliverableRow = Mutable<typeof deliverables.$inferSelect>;
type Requirement = typeof requirements.$inferSelect;

/** What Undo puts back: every field a change can touch. */
const ITEM_FIELDS = ["deliverable_id", "parent_item_id", "position", "kind", "words", "label", "print_words", "fixed_type", "requirement_id", "level", "inside", "bullet", "joined", "covers", "removed_at"] as const;
const DELIVERABLE_FIELDS = ["kind", "name", "source_package_item_id", "format", "position", "removed_at"] as const;
type ItemSnap = Pick<ItemRow, (typeof ITEM_FIELDS)[number]>;
type DeliverableSnap = Pick<DeliverableRow, (typeof DELIVERABLE_FIELDS)[number]>;
/** One record a step wrote: what it held before (null: the step made it) and its version after. */
type Entry<S> = { id: string; before: S | null; version: number };

interface Recorded {
  items: Entry<ItemSnap>[];
  deliverables: Entry<DeliverableSnap>[];
  links_added: string[];
  links_removed: string[];
}

const pick = <T, K extends keyof T>(row: T, fields: readonly K[]) => Object.fromEntries(fields.map((f) => [f, row[f]])) as Pick<T, K>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

class Refused extends Error {}
const refuse = (message: string): never => {
  throw new Refused(message);
};

/** Applies every change, or none of them, and records the step as one change Undo takes back whole. */
export function applyOutlineOps(db: Db, principal: Principal, input: OutlineChange): OutlineResult {
  const parsed = z.array(OUTLINE_OP).max(OPS_MOST).safeParse(input.ops);
  if (!parsed.success) return { ok: false, message: `The changes are not in the form an outline takes: ${parsed.error.issues[0]?.message ?? "check them"}.`, ids: {} };
  if (!parsed.data.length) return { ok: false, message: "Nothing changed: there were no changes to make.", ids: {} };
  try {
    return db.transaction((tx) => run(txDb(tx), principal, input.rfp_id, parsed.data));
  } catch (e) {
    if (e instanceof Refused) return { ok: false, message: e.message, ids: {} };
    throw e;
  }
}

function run(db: Db, principal: Principal, rfp_id: string, ops: OutlineOp[]): OutlineResult {
  const at = new Date().toISOString();
  const actor = principal.actor_id;
  // Everything stored for the RFP, taken-off records too: a record that comes back is the same record.
  const storedItems = new Map(db.select().from(outline_items).where(eq(outline_items.rfp_id, rfp_id)).all().map((r) => [r.item_id, r] as const));
  const storedDels = new Map(db.select().from(deliverables).where(eq(deliverables.rfp_id, rfp_id)).all().map((r) => [r.deliverable_id, r] as const));
  const items = new Map<string, ItemRow>([...storedItems].map(([k, v]) => [k, { ...v }]));
  const dels = new Map<string, DeliverableRow>([...storedDels].map(([k, v]) => [k, { ...v }]));

  // Nothing stored yet: the outline read from the rows is the one the change starts from.
  const fromRows = !outlineStored(db, rfp_id);
  if (fromRows) {
    const d = rowIds.deliverable(rfp_id);
    dels.set(d, { deliverable_id: d, rfp_id, kind: "narrative_word", name: NARRATIVE_NAME, source_package_item_id: null, format: storedDels.get(d)?.format ?? null, position: 0, version: storedDels.get(d)?.version ?? 1, created_by: ROWS_ACTOR, updated_by: ROWS_ACTOR, removed_at: null, created_at: storedDels.get(d)?.created_at ?? at });
    for (const i of rowOutline(db, rfp_id)) {
      const was = storedItems.get(i.id);
      items.set(i.id, { item_id: i.id, rfp_id, deliverable_id: d, parent_item_id: i.parent_id, position: i.position, kind: i.kind, words: i.words, label: i.label, print_words: i.print_words, fixed_type: i.fixed_type, requirement_id: i.requirement_id, level: i.level, inside: i.inside, bullet: i.bullet, joined: i.joined, covers: [], version: was?.version ?? 1, created_by: ROWS_ACTOR, updated_by: ROWS_ACTOR, removed_at: null, created_at: was?.created_at ?? at });
    }
  }
  // The outline the changes start from, so a step that changes nothing writes nothing.
  const startItems = new Map([...items].map(([k, v]) => [k, pick(v, ITEM_FIELDS)] as const));
  const startDels = new Map([...dels].map(([k, v]) => [k, pick(v, DELIVERABLE_FIELDS)] as const));

  const rows = new Map(db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.requirement_id, r] as const));
  const standing = db.select().from(requirement_links).where(and(eq(requirement_links.rfp_id, rfp_id), isNull(requirement_links.removed_at))).all();
  const links_added: string[] = [];
  const links_removed: string[] = [];
  const keys = new Map<string, string>();

  const live = <T extends { removed_at: string | null }>(m: Map<string, T>, id: string) => {
    const v = m.get(id);
    return v && !v.removed_at ? v : undefined;
  };
  const idOf = (r: Ref) => ("key" in r ? (keys.get(r.key) ?? refuse(`No change before this one adds "${r.key}".`)) : r.id);
  const itemOf = (r: Ref) => live(items, idOf(r)) ?? refuse("That item is no longer in the outline. Read the outline again and try again.");
  const delOf = (r: Ref) => live(dels, idOf(r)) ?? refuse("That document is no longer in the outline. Read the outline again and try again.");
  const formatFits = (d: DeliverableRow) => {
    if (d.format && !FORMATTED_KINDS.includes(d.kind)) refuse("Only a Word file TSI writes takes a document format. A buyer's file keeps its own.");
  };
  const keyed = (key: string, id: string) => {
    if (keys.has(key)) refuse(`Two changes add "${key}". Give each one its own key.`);
    keys.set(key, id);
  };
  const children = (deliverable_id: string, parent: string | null) => [...items.values()].filter((i) => !i.removed_at && i.deliverable_id === deliverable_id && i.parent_item_id === parent);
  const descendants = (id: string): ItemRow[] => [...items.values()].filter((i) => !i.removed_at && i.parent_item_id === id).flatMap((c) => [c, ...descendants(c.item_id)]);
  /** Places an item at `position` among its siblings, and numbers them again from 0. */
  const place = (it: ItemRow, position: number) => {
    const sibs = children(it.deliverable_id, it.parent_item_id).filter((s) => s.item_id !== it.item_id).sort((a, b) => a.position - b.position);
    sibs.splice(Math.min(position, sibs.length), 0, it);
    sibs.forEach((s, n) => (s.position = n));
  };
  const renumber = (deliverable_id: string, parent: string | null) => children(deliverable_id, parent).sort((a, b) => a.position - b.position).forEach((s, n) => (s.position = n));
  const parentOf = (deliverable_id: string, r: Ref | null): string | null => {
    if (!r) return null;
    const p = itemOf(r);
    if (p.kind !== "section") refuse("Only a section holds other items. Choose a section, or the top of the document.");
    if (p.deliverable_id !== deliverable_id) refuse("That section is in another document. Choose a section in the same document.");
    return p.item_id;
  };
  const rowOf = (id: string) => {
    const r = rows.get(id);
    if (!r || r.status === "not_applicable") refuse("A row named is no longer on the RFP's list. Reload and try again.");
    return r!;
  };
  /** What an item of its kind may hold; a change that breaks it is refused. */
  const check = (it: ItemRow) => {
    if (it.kind === "fixed_part" && !it.fixed_type) refuse("Say what the fixed part holds, such as a cover letter or a form.");
    if (it.kind !== "fixed_part" && it.fixed_type) refuse("Only a fixed part holds a cover letter, a form or another set part.");
    if (it.kind !== "answer" && it.kind !== "grid" && it.covers.length) refuse("Only an answer or a grid covers RFP rows.");
    if (it.kind === "grid" && it.requirement_id) refuse("A grid is the buyer's table, so it stands for no single row. Say which rows it covers.");
    if (it.requirement_id) {
      const r = rowOf(it.requirement_id);
      if (it.kind === "answer" && r.kind !== "question") refuse("An answer keeps its draft on a question. Choose a question row.");
      if (it.kind === "section" && r.kind !== "heading") refuse("A section stands for a heading row, or for none.");
    }
    if (it.kind === "answer" && it.requirement_id) {
      const other = [...items.values()].find((o) => !o.removed_at && o.item_id !== it.item_id && o.kind === "answer" && o.requirement_id === it.requirement_id);
      if (other) refuse("That question already holds the draft of another answer in the outline. Move that answer instead, or take it off first.");
    }
    if (it.kind !== "section" && [...items.values()].some((c) => !c.removed_at && c.parent_item_id === it.item_id)) refuse("Only a section holds other items. Move the items under it first.");
  };
  /** The rows an item covers, checked: questions and instructions on the RFP, never its own row. */
  const coverable = (it: ItemRow, ids: string[]) => {
    const list = [...new Set(ids)];
    for (const id of list) {
      const r = rowOf(id);
      if (!onMatrix(r)) refuse("An answer covers questions and instructions only. Leave headings, lead-ins and boilerplate out.");
      if (id === it.requirement_id) refuse("An answer cannot cover its own question. Leave it out of the rows.");
    }
    return list;
  };
  const cover = (it: ItemRow, ids: string[]) => {
    if (it.kind !== "answer" && it.kind !== "grid") refuse("Only an answer or a grid covers RFP rows.");
    const list = coverable(it, ids);
    if (!it.requirement_id) {
      it.covers = [...new Set([...it.covers, ...list])];
      return;
    }
    for (const id of list) {
      if (standing.some((l) => l.requirement_id === id && l.answered_by_requirement_id === it.requirement_id && !l.removed_at)) continue;
      const link = { link_id: randomUUID(), rfp_id, requirement_id: id, answered_by_requirement_id: it.requirement_id, confirmed_by: actor, confirmed_at: at, removed_by: null, removed_at: null };
      db.insert(requirement_links).values(link).run();
      standing.push(link);
      links_added.push(link.link_id);
    }
  };
  const uncover = (it: ItemRow, ids: string[]) => {
    const list = new Set(ids);
    if (!it.requirement_id) {
      it.covers = it.covers.filter((c) => !list.has(c));
      return;
    }
    for (const l of standing) {
      if (l.removed_at || l.answered_by_requirement_id !== it.requirement_id || !list.has(l.requirement_id)) continue;
      db.update(requirement_links).set({ removed_by: actor, removed_at: at }).where(eq(requirement_links.link_id, l.link_id)).run();
      l.removed_at = at;
      links_removed.push(l.link_id);
    }
  };
  const firstQuestion = (ids: string[] | undefined) =>
    (ids ?? [])
      .map((id) => rows.get(id))
      .filter((r): r is Requirement => !!r && r.kind === "question")
      .sort((a, b) => a.ordinal - b.ordinal)[0]?.requirement_id ?? null;

  for (const op of ops) {
    if (op.op === "add_deliverable") {
      const id = randomUUID();
      keyed(op.key, id);
      dels.set(id, { deliverable_id: id, rfp_id, kind: op.kind, name: op.name, source_package_item_id: op.source_package_item_id ?? null, format: op.format ?? null, position: [...dels.values()].filter((d) => !d.removed_at).length, version: 1, created_by: actor, updated_by: actor, removed_at: null, created_at: at });
      formatFits(dels.get(id)!);
    } else if (op.op === "set_deliverable") {
      const d = delOf(op.deliverable);
      if (op.name !== undefined) d.name = op.name;
      if (op.format !== undefined) d.format = op.format;
      formatFits(d);
    } else if (op.op === "add") {
      const d = delOf(op.deliverable);
      const id = randomUUID();
      keyed(op.key, id);
      const answerRow = op.kind === "answer" ? (op.requirement_id ?? firstQuestion(op.covers)) : (op.requirement_id ?? null);
      const it: ItemRow = { item_id: id, rfp_id, deliverable_id: d.deliverable_id, parent_item_id: parentOf(d.deliverable_id, op.parent), position: 0, kind: op.kind, words: op.words.trim(), label: op.label?.trim() || null, print_words: op.print_words ?? true, fixed_type: op.fixed_type ?? null, requirement_id: answerRow, level: null, inside: null, bullet: false, joined: false, covers: [], version: 1, created_by: actor, updated_by: actor, removed_at: null, created_at: at };
      check(it);
      items.set(id, it);
      place(it, op.position);
      if (op.covers?.length) cover(it, op.covers.filter((c) => c !== answerRow));
    } else if (op.op === "move") {
      const it = itemOf(op.item);
      const d = op.deliverable ? delOf(op.deliverable) : (live(dels, it.deliverable_id) ?? refuse("That document is no longer in the outline."));
      const parent = parentOf(d.deliverable_id, op.parent);
      if (parent && (parent === it.item_id || descendants(it.item_id).some((c) => c.item_id === parent))) refuse("An item cannot go inside itself. Choose a section outside it.");
      const from = { d: it.deliverable_id, p: it.parent_item_id };
      it.parent_item_id = parent;
      for (const c of [it, ...descendants(it.item_id)]) c.deliverable_id = d.deliverable_id;
      place(it, op.position);
      renumber(from.d, from.p);
    } else if (op.op === "set") {
      const it = itemOf(op.item);
      if (op.kind !== undefined) it.kind = op.kind;
      if (op.words !== undefined) it.words = op.words.trim();
      if (op.label !== undefined) it.label = op.label?.trim() || null;
      if (op.print_words !== undefined) it.print_words = op.print_words;
      if (op.fixed_type !== undefined) it.fixed_type = op.fixed_type ?? null;
      check(it);
    } else if (op.op === "cover") cover(itemOf(op.item), op.requirement_ids);
    else if (op.op === "uncover") uncover(itemOf(op.item), op.requirement_ids);
    else if (op.op === "remove") {
      const it = itemOf(op.item);
      for (const c of [it, ...descendants(it.item_id)]) c.removed_at = at;
      renumber(it.deliverable_id, it.parent_item_id);
    } else {
      const d = delOf(op.deliverable);
      for (const i of items.values()) if (!i.removed_at && i.deliverable_id === d.deliverable_id) i.removed_at = at;
      d.removed_at = at;
    }
  }

  // Write what differs from the outline the changes started from, and what the rows' outline stored.
  const recorded: Recorded = { items: [], deliverables: [], links_added, links_removed };
  let changed = links_added.length + links_removed.length;
  const write = <R extends { version: number; updated_by: string }, S>(
    now: Map<string, R>,
    stored: Map<string, R>,
    start: Map<string, S>,
    fields: readonly (keyof R & keyof S)[],
    out: Entry<S>[],
    save: (id: string, row: R, isNew: boolean) => void,
  ) => {
    for (const [id, row] of now) {
      const snap = pick(row, fields) as unknown as S;
      const was = stored.get(id);
      const wasSnap = was ? (pick(was, fields) as unknown as S) : null;
      if (wasSnap && same(wasSnap, snap)) continue;
      if (!start.has(id) || !same(start.get(id), snap)) {
        changed++;
        row.updated_by = actor;
      }
      row.version = (was?.version ?? 0) + 1;
      save(id, row, !was);
      out.push({ id, before: wasSnap, version: row.version });
    }
  };
  write(dels, storedDels, startDels, DELIVERABLE_FIELDS, recorded.deliverables, (id, row, isNew) => {
    if (isNew) db.insert(deliverables).values(row).run();
    else db.update(deliverables).set({ ...pick(row, DELIVERABLE_FIELDS), version: row.version, updated_by: row.updated_by }).where(eq(deliverables.deliverable_id, id)).run();
  });
  write(items, storedItems, startItems, ITEM_FIELDS, recorded.items, (id, row, isNew) => {
    if (isNew) db.insert(outline_items).values(row).run();
    else db.update(outline_items).set({ ...pick(row, ITEM_FIELDS), version: row.version, updated_by: row.updated_by }).where(eq(outline_items.item_id, id)).run();
  });
  // A step that changes nothing writes nothing, not even the outline read from the rows.
  if (!changed) throw new Refused("Nothing changed: the outline already reads that way.");

  appendEvent(db, principal, {
    rfp_id,
    event_type: "outline.changed",
    related_object_type: "outline",
    related_object_id: rfp_id,
    metadata: { ...recorded, changes: ops.length, stored_from_rows: fromRows },
  });
  return { ok: true, message: `The outline took ${count(ops.length, "change")}.${fromRows ? " It is stored now, starting from the RFP's rows." : ""}`, ids: Object.fromEntries(keys) };
}

/**
 * D-613. Whether an item this Undo brings back has lost its place since: another live answer now holds its question
 * (it would print twice), or another item now stands at its position under the same parent (two items in one place).
 * The step's own items are left out; they all move back together.
 */
function takenSince(db: Db, rfp_id: string, entries: ReadonlyArray<Entry<ItemSnap>>): boolean {
  const back = entries.flatMap((x) => (x.before && !x.before.removed_at ? [x.before] : []));
  if (!back.length) return false;
  const own = new Set(entries.map((x) => x.id));
  const others = db
    .select({ id: outline_items.item_id, deliverable_id: outline_items.deliverable_id, parent_item_id: outline_items.parent_item_id, position: outline_items.position, kind: outline_items.kind, requirement_id: outline_items.requirement_id })
    .from(outline_items)
    .where(and(eq(outline_items.rfp_id, rfp_id), isNull(outline_items.removed_at)))
    .all()
    .filter((o) => !own.has(o.id));
  return back.some((b) =>
    others.some(
      (o) =>
        (b.kind === "answer" && !!b.requirement_id && o.kind === "answer" && o.requirement_id === b.requirement_id) ||
        (o.deliverable_id === b.deliverable_id && o.parent_item_id === b.parent_item_id && o.position === b.position),
    ),
  );
}

/**
 * Undo puts every record the step wrote back as it was, the outline read from the rows included,
 * while nobody has changed any of them since; otherwise the whole step stays.
 */
const reverseOutline: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as Partial<Recorded>;
  const itemEntries = m.items ?? [];
  const delEntries = m.deliverables ?? [];
  const added = new Set(m.links_added ?? []);
  const removed = new Set(m.links_removed ?? []);
  const itemsNow = new Map(itemEntries.length ? db.select().from(outline_items).where(inArray(outline_items.item_id, itemEntries.map((x) => x.id))).all().map((r) => [r.item_id, r] as const) : []);
  const delsNow = new Map(delEntries.length ? db.select().from(deliverables).where(inArray(deliverables.deliverable_id, delEntries.map((x) => x.id))).all().map((r) => [r.deliverable_id, r] as const) : []);
  const moved = "The outline has changed since, so it stays as it is now.";
  if (itemEntries.some((x) => itemsNow.get(x.id)?.version !== x.version) || delEntries.some((x) => delsNow.get(x.id)?.version !== x.version)) return { ok: false, why: moved };
  const linkIds = [...new Set([...added, ...removed])];
  const links = new Map(linkIds.length ? db.select().from(requirement_links).where(inArray(requirement_links.link_id, linkIds)).all().map((l) => [l.link_id, l] as const) : []);
  for (const id of linkIds) {
    const l = links.get(id);
    // A link the step made and took off again ends as it began.
    const wantRemoved = removed.has(id);
    if (!l || !!l.removed_at !== wantRemoved) return { ok: false, why: moved };
  }
  if (e.rfp_id && takenSince(db, e.rfp_id, itemEntries)) return { ok: false, why: moved };
  const at = new Date().toISOString();
  const back: Recorded = { items: [], deliverables: [], links_added: [], links_removed: [] };
  for (const x of delEntries) {
    const row = delsNow.get(x.id)!;
    const to = x.before ?? { ...pick(row, DELIVERABLE_FIELDS), removed_at: row.removed_at ?? at };
    db.update(deliverables).set({ ...to, version: row.version + 1, updated_by: by.principal.actor_id }).where(eq(deliverables.deliverable_id, x.id)).run();
    back.deliverables.push({ id: x.id, before: pick(row, DELIVERABLE_FIELDS), version: row.version + 1 });
  }
  for (const x of itemEntries) {
    const row = itemsNow.get(x.id)!;
    const to = x.before ?? { ...pick(row, ITEM_FIELDS), removed_at: row.removed_at ?? at };
    db.update(outline_items).set({ ...to, version: row.version + 1, updated_by: by.principal.actor_id }).where(eq(outline_items.item_id, x.id)).run();
    back.items.push({ id: x.id, before: pick(row, ITEM_FIELDS), version: row.version + 1 });
  }
  for (const id of linkIds) {
    if (added.has(id) && removed.has(id)) continue;
    if (added.has(id)) {
      db.update(requirement_links).set({ removed_by: by.principal.actor_id, removed_at: at }).where(eq(requirement_links.link_id, id)).run();
      back.links_removed.push(id);
    } else {
      db.update(requirement_links).set({ removed_by: null, removed_at: null }).where(eq(requirement_links.link_id, id)).run();
      back.links_added.push(id);
    }
  }
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "outline.changed",
    reason: by.reason ?? UNDID,
    related_object_type: "outline",
    related_object_id: e.related_object_id,
    metadata: { ...back, ...reverses(e, by) },
  });
  return { ok: true };
};

export const OUTLINE_REVERSERS = {
  "outline.changed": reverseOutline,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;

/**
 * The RFP rows an outline item a person or Signet set out stands for, taken-off items too, as a
 * matrix link keeps both its rows: Read again keeps them, so the item never points at nothing.
 */
export function rowsSetOut(db: Db, rfp_id: string): string[] {
  return db
    .select({ id: outline_items.requirement_id, made: outline_items.created_by, by: outline_items.updated_by })
    .from(outline_items)
    .where(eq(outline_items.rfp_id, rfp_id))
    .all()
    .flatMap((i) => (i.id && (i.made !== ROWS_ACTOR || i.by !== ROWS_ACTOR) ? [i.id] : []));
}

/** Whether an outline item a person or Signet set out stands for the row. */
export function rowSetOut(db: Db, requirement_id: string): boolean {
  return db
    .select({ made: outline_items.created_by, by: outline_items.updated_by })
    .from(outline_items)
    .where(eq(outline_items.requirement_id, requirement_id))
    .all()
    .some((i) => i.made !== ROWS_ACTOR || i.by !== ROWS_ACTOR);
}

/**
 * Before rows go (Read again, Undo of an added row): an item only read from the rows lets go of
 * its row and leaves the outline, as the row leaves the Word body. Its new version keeps an older
 * Undo from putting it back on a row that is gone.
 */
export function releaseRows(db: Db, requirement_ids: readonly string[]): void {
  if (!requirement_ids.length) return;
  const at = new Date().toISOString();
  for (let i = 0; i < requirement_ids.length; i += 500) {
    for (const it of db.select().from(outline_items).where(inArray(outline_items.requirement_id, requirement_ids.slice(i, i + 500))).all()) {
      db.update(outline_items)
        .set({ requirement_id: null, removed_at: it.removed_at ?? at, version: it.version + 1 })
        .where(eq(outline_items.item_id, it.item_id))
        .run();
    }
  }
}
