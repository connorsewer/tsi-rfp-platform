import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { labelFixer } from "@/lib/rfp/source-label";
import { REMOVED_STATUS, inDocumentOrder } from "./outline";
import { rowNames } from "./row-name";

/** D-433 names (src/lib/extract/row-name.ts) read from the database. */

/** One RFP's names, as its pages show them. */
export function rowNamesFor(db: Db, rfp_id: string): Map<string, string> {
  return rowNames(inDocumentOrder(db, rfp_id), labelFixer(db, rfp_id));
}

/**
 * Every row, removed ones included, each removed row with the kind it had: removing a row stores it as
 * boilerplate, so without this a removed "3.2 · Q1" would read "3.2 · B1". The kind comes from its latest
 * removal (a row joined into another has none and stays as stored).
 */
function rowsAsTheyWere(db: Db, rfp_id: string) {
  const rows = inDocumentOrder(db, rfp_id, { removed: true });
  if (!rows.some((r) => r.status === REMOVED_STATUS)) return rows;
  const was = new Map<string, string>();
  for (const e of db
    .select({ id: workflow_events.related_object_id, kind: workflow_events.previous_state })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.removed")))
    .orderBy(desc(workflow_events.sequence))
    .all())
    if (e.id && e.kind && !was.has(e.id)) was.set(e.id, e.kind);
  return rows.map((r) => (r.status === REMOVED_STATUS && was.has(r.requirement_id) ? { ...r, kind: was.get(r.requirement_id)! } : r));
}

/**
 * Names for rows of any RFPs, read once per RFP. A removed row keeps the name it would have had
 * where it sat, so a message about it still says which one it was.
 */
export function rowNamesOf(db: Db, requirement_ids: readonly string[]): Map<string, string> {
  const want = [...new Set(requirement_ids)];
  if (!want.length) return new Map();
  const byRfp = new Map<string, string[]>();
  for (const r of db.select({ id: requirements.requirement_id, rfp_id: requirements.rfp_id }).from(requirements).where(inArray(requirements.requirement_id, want)).all()) byRfp.set(r.rfp_id, [...(byRfp.get(r.rfp_id) ?? []), r.id]);
  const out = new Map<string, string>();
  for (const [rfp_id, ids] of byRfp) {
    const fix = labelFixer(db, rfp_id);
    const live = rowNames(inDocumentOrder(db, rfp_id), fix);
    let all: Map<string, string> | null = null;
    for (const id of ids) {
      let n = live.get(id);
      if (!n) n = (all ??= rowNames(rowsAsTheyWere(db, rfp_id), fix)).get(id);
      if (n) out.set(id, n);
    }
  }
  return out;
}

/** One row's name; null for a row that is not there or an unnumbered heading. */
export function rowNameOf(db: Db, requirement_id: string): string | null {
  return rowNamesOf(db, [requirement_id]).get(requirement_id) ?? null;
}

export interface RowLike {
  requirement_id: string;
  source_label: string | null;
  ordinal: number;
}

/**
 * Names one RFP's rows, read once: for a message or a list that names several rows. A row the
 * names do not cover (an unnumbered heading) falls back to its text's place, as before.
 */
export function namer(db: Db, rfp_id: string): (r: RowLike) => string {
  const fix = labelFixer(db, rfp_id);
  const live = rowNames(inDocumentOrder(db, rfp_id), fix);
  let all: Map<string, string> | null = null;
  return (r) => {
    const n = live.get(r.requirement_id);
    if (n) return n;
    all ??= rowNames(rowsAsTheyWere(db, rfp_id), fix);
    return all.get(r.requirement_id) ?? fix(r.source_label) ?? `#${r.ordinal + 1}`;
  };
}

/** One row's name, for a message about one row (reads its RFP once). */
export const rowName = (db: Db, r: RowLike & { rfp_id: string }) => namer(db, r.rfp_id)(r);

/**
 * Names rows of any RFPs as they are asked for, reading each RFP once: for a list that spans RFPs
 * (Library, Insights). Null for a row that is not there.
 */
export function lazyRowNames(db: Db): (requirement_id: string) => string | null {
  const byRfp = new Map<string, Map<string, string>>();
  return (id) => {
    // A row of an RFP already read needs no query: its names cover every row of that RFP.
    for (const names of byRfp.values()) if (names.has(id)) return names.get(id)!;
    const r = db.select({ rfp_id: requirements.rfp_id }).from(requirements).where(eq(requirements.requirement_id, id)).get();
    if (!r) return null;
    let names = byRfp.get(r.rfp_id);
    if (!names) byRfp.set(r.rfp_id, (names = rowNamesWithRemoved(db, r.rfp_id)));
    return names.get(id) ?? null;
  };
}

/** Every row's name: live rows as their pages show them, then a removed row's name where it sat (for a list that still shows removed rows, such as an expert's desk). */
export function rowNamesWithRemoved(db: Db, rfp_id: string): Map<string, string> {
  const fix = labelFixer(db, rfp_id);
  const all = rowNames(rowsAsTheyWere(db, rfp_id), fix);
  for (const [id, n] of rowNames(inDocumentOrder(db, rfp_id), fix)) all.set(id, n);
  return all;
}

/**
 * One question as a save message names it: its name as the pages show it ("4.01", or "4.01 · Q1" where
 * it has no number of its own, D-433). A toast outlives a move to the next question (Nikki, 10-26), so it says which one it
 * was about. Null for a row that isn't there.
 */
export function questionName(db: Db, requirement_id: string): string | null {
  const r = db.select({ rfp_id: requirements.rfp_id, requirement_id: requirements.requirement_id, source_label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  if (!r) return null;
  return rowName(db, r);
}
