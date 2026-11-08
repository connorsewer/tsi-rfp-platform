import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { practice_rfps, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { isDone } from "@/lib/rfp/lifecycle";
import { compareLabels, labelFixer } from "@/lib/rfp/source-label";
import { contractTerms } from "@/lib/write/contract-positions";
import { inDocumentOrder, isHeading, REMOVED_STATUS } from "./outline";
import { requirementsView } from "./requirements-view";

/**
 * D-429, part 1. A one-time step before every page reads rows in one order, the stored one (ordinal).
 *
 * Today the Requirements list, and Draft, sort an RFP with no heading rows by label, while the Word
 * response, the compliance matrix, Ask's lines, Join and Move read the stored order. This puts each
 * such RFP's stored order in the order its rows read on the list today: numbered rows by label, and a
 * row with no number (or a removed one) right after the row it follows now. Every row gets its own
 * ordinal, changed only as far as needed, as Move does. So once part 2 makes the list read the stored
 * order, nothing a person sees on the list moves.
 *
 * It leaves alone: RFPs with headings (they already read in stored order), practice RFPs, sent and
 * closed RFPs, RFPs in review (unless named with `include`), and any RFP where a person moved, split,
 * joined or added rows (the stored order there is the one they set).
 *
 * The dry run works out the new order by writing it inside a transaction it then rolls back, so it takes a
 * short write lock per RFP; nothing is kept.
 *
 * One `requirements.reordered` event per RFP holds every ordinal it changed, so `undoOrderFix` can put
 * them back. Running it again finds nothing to do. Used by scripts/d429-order.ts.
 */

export const REORDERED = "requirements.reordered";

/** The response is being checked (the deal owner, an expert, final QA), so the order changes only on Connor's word. */
const IN_REVIEW = new Set(["owner_review", "domain_review", "final_qa", "submission_ready"]);

export type SkipReason = "headings" | "practice" | "sent or closed" | "in review" | "a person moved rows here" | "a person split, joined or added rows here";

/** [requirement id, ordinal before, ordinal after]. */
export type OrdinalChange = [string, number, number];

export interface OrderOutputs {
  /** The rows of the Word response and the compliance matrix, in stored order. */
  word: string[];
  /** The Requirements list, Ask's Requirements view and the gates export. */
  list: string[];
  gates: string[];
  /** The contract exceptions table. */
  contract: string[];
  /** Each row's name as the list shows it ("1.01", or "1.01 · Q1" where Signet named it, D-433). */
  labels: Map<string, string>;
  /** The rows Signet named, since the buyer gave them no number. */
  signet: Set<string>;
}

export interface RfpOrderPlan {
  rfp_id: string;
  rfp_name: string;
  state: string;
  changes: OrdinalChange[];
  /** Rows whose place among the others changes, not only their number. */
  moved: number;
  /** Two or more rows that share an ordinal today. */
  shared: number;
  /** Rows with no number whose D-433 name ("10 · Q1") changes, as [name before, name after]. */
  renamed: Array<[string, string]>;
  before: OrderOutputs;
  after: OrderOutputs;
  /** Each row's name as the list shows it today, for the example. */
  names: Map<string, string>;
  /** Every row and its number when counted: a row added, removed or renumbered since leaves the RFP alone. */
  stamp: string;
}

export interface OrderFixPlan {
  rfps: RfpOrderPlan[];
  skipped: Array<{ rfp_id: string; rfp_name: string; reason: SkipReason }>;
}

type Row = ReturnType<typeof inDocumentOrder>[number];

const stampOf = (rows: readonly Row[]) => rows.map((r) => `${r.requirement_id}:${r.ordinal}`).join(",");

/** Every row, removed ones too, in stored order. */
function allRows(db: Db, rfp_id: string): Row[] {
  return inDocumentOrder(db, rfp_id, { removed: true });
}

/**
 * The order the list reads today for an RFP with no headings, kept for rows with no number: each
 * numbered row by label, carrying the rows after it that have no number, in their stored order. Rows
 * before the first numbered row stay first. Equal labels keep their stored order.
 */
export function listOrder(rows: readonly Row[], fix: (label: string | null) => string | null): Row[] {
  const lead: Row[] = [];
  const groups: Array<{ label: string; at: number; rows: Row[] }> = [];
  rows.forEach((r, at) => {
    const label = r.status === REMOVED_STATUS ? null : fix(r.source_label);
    if (label) groups.push({ label, at, rows: [r] });
    else (groups.length ? groups[groups.length - 1].rows : lead).push(r);
  });
  groups.sort((a, b) => compareLabels(a.label, b.label) || a.at - b.at);
  return [...lead, ...groups.flatMap((g) => g.rows)];
}

/** Ordinals for rows in this order, each its own, keeping a row's number where it already reads after the row above. */
export function ordinalsFor(order: readonly Row[]): OrdinalChange[] {
  const out: OrdinalChange[] = [];
  let prev = -Infinity;
  for (const r of order) {
    const next = r.ordinal > prev ? r.ordinal : prev + 1;
    if (next !== r.ordinal) out.push([r.requirement_id, r.ordinal, next]);
    prev = next;
  }
  return out;
}

function outputs(db: Db, rfp_id: string): OrderOutputs {
  const view = requirementsView(db, rfp_id).rows;
  return {
    word: inDocumentOrder(db, rfp_id).map((r) => r.requirement_id),
    list: view.map((r) => r.id),
    gates: view.filter((r) => r.gate).map((r) => r.id),
    contract: contractTerms(db, rfp_id).map((t) => t.requirement_id),
    labels: new Map(view.map((r) => [r.id, r.label] as const)),
    signet: new Set(view.filter((r) => r.named).map((r) => r.id)),
  };
}

/** What a person did to the order of this RFP's rows, if anything. */
function personOrdered(db: Db, rfp_id: string): SkipReason | null {
  const events = db
    .select({ type: workflow_events.event_type, actor_type: workflow_events.actor_type, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["requirement.moved", "requirement.added", "requirement.edited"])))
    .all();
  if (events.some((e) => e.type === "requirement.moved")) return "a person moved rows here";
  const m = (e: (typeof events)[number]) => (e.metadata ?? {}) as Record<string, unknown>;
  if (events.some((e) => (e.type === "requirement.added" && e.actor_type === "user") || (e.type === "requirement.edited" && Array.isArray(m(e).joined)))) return "a person split, joined or added rows here";
  return null;
}

class Rollback extends Error {}

function write(db: Db, changes: readonly OrdinalChange[], at: "after" | "before") {
  // Through a free number first, so no step leaves two rows on one ordinal for long, and any order works.
  for (const [id] of changes) db.update(requirements).set({ ordinal: -1_000_000 }).where(eq(requirements.requirement_id, id)).run();
  for (const [id, before, after] of changes) db.update(requirements).set({ ordinal: at === "after" ? after : before }).where(eq(requirements.requirement_id, id)).run();
}

export function planOrderFix(db: Db, opts: { include?: readonly string[] } = {}): OrderFixPlan {
  const all = db.select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).all();
  // --include names an RFP by id, or by a name only one RFP has.
  const include = new Set<string>();
  for (const x of opts.include ?? []) {
    const hits = all.filter((r) => r.rfp_id === x || r.rfp_name === x);
    if (hits.length !== 1) throw new Error(hits.length ? `"${x}" names ${hits.length} RFPs. Use its id.` : `No RFP is named "${x}".`);
    include.add(hits[0].rfp_id);
  }
  const practice = new Set(db.select({ id: practice_rfps.rfp_id }).from(practice_rfps).all().map((p) => p.id));
  const plan: OrderFixPlan = { rfps: [], skipped: [] };
  for (const rfp of all) {
    const rows = allRows(db, rfp.rfp_id);
    if (!rows.length) continue;
    const skip = (reason: SkipReason) => plan.skipped.push({ rfp_id: rfp.rfp_id, rfp_name: rfp.rfp_name, reason });
    if (rows.some((r) => r.status !== REMOVED_STATUS && isHeading(r))) {
      skip("headings");
      continue;
    }
    if (practice.has(rfp.rfp_id)) {
      skip("practice");
      continue;
    }
    if (isDone(rfp.state)) {
      skip("sent or closed");
      continue;
    }
    const person = personOrdered(db, rfp.rfp_id);
    if (person) {
      skip(person);
      continue;
    }
    const order = listOrder(rows, labelFixer(db, rfp.rfp_id));
    const changes = ordinalsFor(order);
    if (!changes.length) continue;
    if (IN_REVIEW.has(rfp.state) && !include.has(rfp.rfp_id)) {
      skip("in review");
      continue;
    }
    const seen = new Map<number, number>();
    for (const r of rows) seen.set(r.ordinal, (seen.get(r.ordinal) ?? 0) + 1);
    const before = outputs(db, rfp.rfp_id);
    let after!: OrderOutputs;
    try {
      db.transaction((tx) => {
        write(tx as unknown as Db, changes, "after");
        after = outputs(tx as unknown as Db, rfp.rfp_id);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    const names = before.labels;
    const place = new Map(rows.map((r, i) => [r.requirement_id, i] as const));
    const moved = order.filter((r, i) => place.get(r.requirement_id) !== i).length;
    // A row with no number is named after the number above it ("1.01 · Q1", D-433), so a new place can rename it.
    const renamed = [...before.labels].flatMap(([id, was]): Array<[string, string]> => {
      const now = after.labels.get(id);
      return now && now !== was && before.signet.has(id) ? [[was, now]] : [];
    });
    plan.rfps.push({ rfp_id: rfp.rfp_id, rfp_name: rfp.rfp_name, state: rfp.state, changes, moved, shared: [...seen.values()].filter((n) => n > 1).reduce((a, n) => a + n, 0), renamed, before, after, names, stamp: stampOf(rows) });
  }
  return plan;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Which of the RFP's outputs read in a new order once this is applied. */
export function changedOutputs(p: RfpOrderPlan): { word: boolean; list: boolean; gates: boolean; contract: boolean; listAfterPart2: boolean } {
  return {
    word: !same(p.before.word, p.after.word),
    list: !same(p.before.list, p.after.list),
    gates: !same(p.before.gates, p.after.gates),
    contract: !same(p.before.contract, p.after.contract),
    // Part 2 makes the list read the stored order: today's list against the new stored order, removed rows left out.
    listAfterPart2: !same(p.before.list, p.after.word),
  };
}

/** A few row names around the first place an order differs: "1.01, 1.02, #3". */
export function example(p: RfpOrderPlan, key: Exclude<keyof OrderOutputs, "labels" | "signet"> | "listAfterPart2" = "word"): { before: string; after: string } | null {
  const a = key === "listAfterPart2" ? p.before.list : p.before[key];
  const b = key === "listAfterPart2" ? p.after.word : p.after[key];
  const i = a.findIndex((x, k) => x !== b[k]);
  if (i === -1) return null;
  const from = Math.max(0, i - 1);
  const show = (ids: readonly string[]) => ids.slice(from, from + 4).map((id) => p.names.get(id) ?? "?").join(", ");
  return { before: show(a), after: show(b) };
}

/**
 * Writes each RFP's plan in one transaction with one event, only while its rows still read as the plan
 * read them: a row added, moved or renumbered since makes that RFP count as skipped.
 */
export function applyOrderFix(db: Db, plan: OrderFixPlan, actor: { actor_type: "system" | "user"; actor_id: string }): { written: string[]; changed_since: string[] } {
  const written: string[] = [];
  const changed_since: string[] = [];
  for (const p of plan.rfps) {
    db.transaction((tx) => {
      const t = tx as unknown as Db;
      if (stampOf(allRows(t, p.rfp_id)) !== p.stamp || personOrdered(t, p.rfp_id)) {
        changed_since.push(p.rfp_name);
        return;
      }
      write(t, p.changes, "after");
      recordEvent(t, {
        rfp_id: p.rfp_id,
        event_type: REORDERED,
        actor_type: actor.actor_type,
        actor_id: actor.actor_id,
        correlation_id: `d429-order-${p.rfp_id}`,
        reason: "D-429: the stored order set to the order the Requirements list shows",
        metadata: { ordinals: p.changes, moved: p.moved },
      });
      written.push(p.rfp_name);
    });
  }
  return { written, changed_since };
}

/**
 * Puts back the ordinals the last `requirements.reordered` event on this RFP changed (none when that event was an undo), for rows that still
 * hold the number it gave them. Returns how many came back and how many changed since.
 */
export function undoOrderFix(db: Db, rfp_id: string, actor: { actor_type: "system" | "user"; actor_id: string }): { back: number; changed_since: number } | null {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, REORDERED)))
    .orderBy(asc(workflow_events.sequence))
    .all()
    .at(-1);
  // Nothing to put back, or the last change was already put back.
  if (!e || (e.metadata as Record<string, unknown> | null)?.undo) return null;
  const changes = ((e.metadata as { ordinals?: OrdinalChange[] }).ordinals ?? []) as OrdinalChange[];
  let result = { back: 0, changed_since: 0 };
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const now = new Map(allRows(t, rfp_id).map((r) => [r.requirement_id, r.ordinal] as const));
    const still = changes.filter(([id, , after]) => now.get(id) === after);
    write(t, still, "before");
    recordEvent(t, {
      rfp_id,
      event_type: REORDERED,
      actor_type: actor.actor_type,
      actor_id: actor.actor_id,
      correlation_id: `d429-order-undo-${rfp_id}`,
      reason: "D-429: the stored order put back as it was",
      metadata: { ordinals: still.map(([id, before, after]) => [id, after, before]), undo: true, undoes: e.event_id },
    });
    result = { back: still.length, changed_since: changes.length - still.length };
  });
  return result;
}
