import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { typeByRule } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import { package_items, requirement_confirmations, requirement_reads, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { withoutReversed } from "@/lib/actions/reverse";
import { practiceIds } from "@/lib/tour/practice-scope";
import { DAY_MS } from "@/lib/time/day";
import { fileOfRows } from "./list-confirm";
import { inDocumentOrder } from "./outline";

/**
 * D-392. Where people's hand work on Requirements goes, so the next AI steps go where they save the most
 * (plan "Let AI do more of Requirements", step 1). It reads the record only: each change a person made to
 * a requirement row, split by what it changed (kind and to which kind, level, words, number, join, split,
 * the reads' disagreement settled), rows removed and added and why, moves, owners, heading print and
 * gates; and per file, the latest read's passages and disagreements and whether a person confirmed it.
 * Undone changes and their undos are left out, and so are practice RFPs (D-132). No requirement words
 * leave: counts, kinds and ids only, with the RFP's and file's names fenced as record text by the caller.
 */

/** The event types that are a person's work on the list. */
export const HAND_WORK_TYPES = [
  "requirement.edited",
  "requirement.removed",
  "requirement.added",
  "requirement.moved",
  "requirement.owner_assigned",
  "requirement.expert_set",
  "requirement.heading_print_set",
  "requirement_gate.added",
  "requirement_gate.removed",
  "requirement_gate.category_changed",
  "requirement_gate.disposition_recorded",
  "requirements.confirmed",
  "requirements.reread",
  "requirement.question_print_set",
  "requirement.text_confirmed",
  "requirement.destination_set",
] as const;

type Meta = Record<string, unknown>;
const meta = (m: unknown): Meta => (m && typeof m === "object" ? (m as Meta) : {});
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const bump = (o: Record<string, number>, k: string, n = 1) => (o[k] = (o[k] ?? 0) + n);

/**
 * The fields an edit really changed. Mark as on a row the reads disagreed on lists "kind" even when the
 * person kept the kind it had, so kind and heading level count only when before and after differ.
 */
export function changedFields(m: Meta): string[] {
  const changed = Array.isArray(m.changed) ? (m.changed as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const before = meta(m.before);
  const after = meta(m.after);
  return [...new Set(changed)].filter((f) => !(f === "kind" || f === "heading_level") || !("before" in m) || before[f] !== after[f]);
}

/** What one requirement.edited event was, in the plan's words. */
export function editShape(m: Meta): string {
  if (m.joined !== undefined) return "join";
  if (typeof m.split_into === "string") return "split";
  const changed = changedFields(m);
  const own = changed.filter((c) => c !== "second_read_kind");
  if (own.length === 0) return changed.includes("second_read_kind") ? "reads_settled_unchanged" : "other";
  if (own.includes("kind") || own.includes("heading_level")) return "kind";
  if (own.includes("requirement_text")) return "words";
  if (own.includes("mandatory_level")) return "level";
  if (own.includes("source_label")) return "number";
  return "details";
}

export interface HandWorkTotals {
  /** Every change counted below, after undone ones are taken out. */
  changes: number;
  /**
   * Changes made one at a time, and changes that came in a batch: two or more of the same act under one
   * correlation id (one press, many rows), or a join. Ask gives one correlation id per turn, so Ask's acts
   * in one turn count as one batch.
   */
  one_at_a_time: number;
  in_batches: number;
  /** requirement.edited by what it changed. */
  edits: Record<string, number>;
  /** Kind changes as "from → to", e.g. "question → boilerplate". */
  kind_changes: Record<string, number>;
  /** Fields people changed, each counted once per change. */
  fields: Record<string, number>;
  /** Edits on rows the two reads disagreed on (the person settled it). */
  settled_disagreements: number;
  /** Rows removed by hand, by the row's kind then, and rows removed by a join. */
  removed: Record<string, number>;
  removed_by_join: number;
  /** Rows added, by how: by hand, from a passage left off the list, by a split. */
  added: Record<string, number>;
  moved: number;
  owners_set: number;
  /** D-509: experts a person chose for rows. */
  experts_set: number;
  /** Heading print set, by what it was set to. */
  heading_print: Record<string, number>;
  gates: Record<string, number>;
  lists_confirmed: number;
  read_again: number;
  /** Other acts on rows: question print, words checked against a scan, where an answer goes. */
  other_acts: Record<string, number>;
  /** Changes by how they were made: button, ask, agent. */
  by: Record<string, number>;
}

const empty = (): HandWorkTotals => ({
  changes: 0,
  one_at_a_time: 0,
  in_batches: 0,
  edits: {},
  kind_changes: {},
  fields: {},
  settled_disagreements: 0,
  removed: {},
  removed_by_join: 0,
  added: {},
  moved: 0,
  owners_set: 0,
  experts_set: 0,
  heading_print: {},
  gates: {},
  lists_confirmed: 0,
  read_again: 0,
  other_acts: {},
  by: {},
});

export interface HandWorkFile {
  package_item_id: string;
  name: string;
  /** The latest read: every passage, and the rows the two reads disagreed on. */
  passages: number | null;
  disagreements: number | null;
  read_complete: boolean | null;
  /** Rows now on the list from this file, by kind (removed rows left out). */
  rows: Record<string, number>;
  /** Who confirmed the list and when, and whether that confirm names the latest read; null while nobody has. */
  confirmed: { by: string; at: string; current: boolean } | null;
}

export interface HandWorkRfp {
  rfp_id: string;
  name: string;
  stage: string;
  totals: HandWorkTotals;
  /** Rows now on the list, by kind, and how many distinct rows people changed. */
  rows: Record<string, number>;
  rows_changed: number;
  rows_changed_twice_or_more: number;
  files: HandWorkFile[];
}

export interface HandWork {
  window: { days: number; since: string };
  totals: HandWorkTotals;
  rfps: HandWorkRfp[];
}

interface Ev {
  event_id: string;
  event_type: string;
  rfp_id: string | null;
  correlation_id: string;
  related_object_id: string | null;
  new_state: string | null;
  metadata: unknown;
}

function add(t: HandWorkTotals, e: Ev, batched: boolean) {
  const m = meta(e.metadata);
  t.changes++;
  if (batched) t.in_batches++;
  else t.one_at_a_time++;
  bump(t.by, str(m.via) ?? "button");
  switch (e.event_type) {
    case "requirement.edited": {
      const shape = editShape(m);
      bump(t.edits, shape);
      for (const f of changedFields(m)) bump(t.fields, f);
      const before = meta(m.before);
      const after = meta(m.after);
      if (before.second_read_kind) t.settled_disagreements++;
      if (shape === "kind") {
        const from = str(before.kind) ?? "unknown";
        const to = str(after.kind) ?? "unknown";
        bump(t.kind_changes, from === to ? `${from} level` : `${from} → ${to}`);
      }
      break;
    }
    case "requirement.removed":
      if (typeof m.joined_into === "string") t.removed_by_join++;
      else bump(t.removed, str(m.kind) ?? "unknown");
      break;
    case "requirement.added":
      bump(
        t.added,
        typeof m.split_from === "string" ? "split" : typeof m.put_back_of === "string" ? "put_back" : typeof m.from_package_item_id === "string" ? "from_addendum" : m.from_flagged_passage ? "from_left_off_list" : "by_hand",
      );
      break;
    case "requirement.moved":
      t.moved++;
      break;
    case "requirement.owner_assigned":
      t.owners_set++;
      break;
    case "requirement.expert_set":
      t.experts_set++;
      break;
    case "requirement.heading_print_set":
      bump(t.heading_print, str(m.after) ?? "cleared");
      break;
    case "requirements.confirmed":
      t.lists_confirmed++;
      break;
    case "requirements.reread":
      t.read_again++;
      break;
    case "requirement.question_print_set":
    case "requirement.text_confirmed":
    case "requirement.destination_set":
      bump(t.other_acts, e.event_type.replace("requirement.", ""));
      break;
    default:
      bump(t.gates, e.event_type.replace("requirement_gate.", ""));
  }
}

/** People's work on Requirements over the last `days` days, across RFPs or for one. */
export function handWork(db: Db, opts: { days: number; rfp_id?: string; now?: number }): HandWork {
  const since = new Date((opts.now ?? Date.now()) - opts.days * DAY_MS).toISOString();
  const practice = practiceIds(db);
  const raw = db
    .select({
      event_id: workflow_events.event_id,
      event_type: workflow_events.event_type,
      rfp_id: workflow_events.rfp_id,
      correlation_id: workflow_events.correlation_id,
      related_object_id: workflow_events.related_object_id,
      new_state: workflow_events.new_state,
      metadata: workflow_events.metadata,
    })
    .from(workflow_events)
    .where(
      and(
        gte(workflow_events.event_at, since),
        inArray(workflow_events.event_type, [...HAND_WORK_TYPES]),
        inArray(typeByRule(), ["user", "integration"]),
        opts.rfp_id ? eq(workflow_events.rfp_id, opts.rfp_id) : undefined,
      ),
    )
    .orderBy(asc(workflow_events.sequence))
    .all()
    .filter((e) => e.rfp_id && !practice.has(e.rfp_id));
  // An undo is a change too, but it and the change it undid cancel out: neither was work that stayed.
  const events = withoutReversed(raw) as Ev[];

  // One press that changed many rows writes the same act under one correlation id. Acts that only ride along
  // (a gate unmarked when its owner changes) are a different type, so they don't make a press a batch.
  const key = (e: Ev) => `${e.event_type}|${e.correlation_id}`;
  const perPress = new Map<string, number>();
  for (const e of events) perPress.set(key(e), (perPress.get(key(e)) ?? 0) + 1);
  const joined = (e: Ev) => meta(e.metadata).joined !== undefined || typeof meta(e.metadata).joined_into === "string";

  const totals = empty();
  const byRfp = new Map<string, { totals: HandWorkTotals; touched: Map<string, number> }>();
  for (const e of events) {
    const batched = joined(e) || (perPress.get(key(e)) ?? 0) > 1;
    add(totals, e, batched);
    const r = byRfp.get(e.rfp_id!) ?? { totals: empty(), touched: new Map<string, number>() };
    add(r.totals, e, batched);
    if (e.event_type === "requirement.edited" && e.related_object_id) r.touched.set(e.related_object_id, (r.touched.get(e.related_object_id) ?? 0) + 1);
    byRfp.set(e.rfp_id!, r);
  }

  const ids = [...byRfp.keys()];
  const rfpRows = ids.length
    ? db.select({ rfp_id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name, stage: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, ids)).all()
    : [];
  const rfps: HandWorkRfp[] = rfpRows.map((rfp) => {
    const r = byRfp.get(rfp.rfp_id)!;
    const touched = [...r.touched.values()];
    return {
      rfp_id: rfp.rfp_id,
      name: rfp.name,
      stage: rfp.stage,
      totals: r.totals,
      ...listNow(db, rfp.rfp_id),
      rows_changed: touched.length,
      rows_changed_twice_or_more: touched.filter((n) => n > 1).length,
    };
  });
  rfps.sort((a, b) => b.totals.changes - a.totals.changes);
  return { window: { days: opts.days, since }, totals, rfps };
}

/** The list as it stands: rows by kind, and per file read for requirements, its latest read and confirm. */
function listNow(db: Db, rfp_id: string): { rows: Record<string, number>; files: HandWorkFile[] } {
  const live = inDocumentOrder(db, rfp_id);
  const rows: Record<string, number> = {};
  for (const r of live) bump(rows, r.kind);

  const reads = db.select().from(requirement_reads).where(eq(requirement_reads.rfp_id, rfp_id)).orderBy(desc(requirement_reads.read_at), sql`rowid desc`).all();
  const latest = new Map<string, (typeof reads)[number]>();
  for (const r of reads) if (!latest.has(r.package_item_id)) latest.set(r.package_item_id, r);
  const fileIds = [...latest.keys()];
  if (!fileIds.length) return { rows, files: [] };

  const names = new Map(
    db
      .select({ id: package_items.package_item_id, name: package_items.normalized_display_name })
      .from(package_items)
      .where(inArray(package_items.package_item_id, fileIds))
      .all()
      .map((p) => [p.id, p.name] as const),
  );
  const confirms = db.select().from(requirement_confirmations).where(eq(requirement_confirmations.rfp_id, rfp_id)).orderBy(desc(requirement_confirmations.confirmed_at), sql`rowid desc`).all();
  // A row's file as the Requirements page finds it: its first passage, else its citations (D-196).
  const fileOf = fileOfRows(db, rfp_id, live);
  const perFile = new Map<string, Record<string, number>>();
  for (const r of live) {
    const file = fileOf.get(r.requirement_id);
    if (!file) continue;
    bump(perFile.get(file) ?? (perFile.set(file, {}), perFile.get(file)!), r.kind);
  }

  const files = fileIds.map((id): HandWorkFile => {
    const read = latest.get(id)!;
    const c = confirms.find((x) => x.package_item_id === id);
    return {
      package_item_id: id,
      name: names.get(id) ?? "",
      passages: read.passage_count,
      disagreements: read.disagreements,
      read_complete: read.complete,
      rows: perFile.get(id) ?? {},
      confirmed: c ? { by: c.confirmed_by, at: c.confirmed_at, current: c.requirement_read_id === read.requirement_read_id } : null,
    };
  });
  return { rows, files };
}
