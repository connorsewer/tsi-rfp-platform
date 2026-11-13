import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items, proposed_changes, requirements, response_items } from "@/lib/domain/schema";
import { hangsOff, removeRequirement, requirementDependents } from "./edit";
import { fileOfRows } from "./list-confirm";
import { REMOVED_STATUS } from "./outline";

/**
 * A question a read listed twice: two rows with the same words naming the same answer cell (PECO's
 * Bidder Contact sheet, read by an older reader). One row keeps the cell: the one with an answer, else
 * the first in reading order. Each other row is its twin, taken off the list the way Remove a requirement
 * takes it (D-352), so Put back on Requirements returns it. A twin something hangs off stays, and says why.
 */
export interface Twin {
  cell: string;
  kept: { requirement_id: string; label: string | null };
  twin: { requirement_id: string; label: string | null };
  /** Why the twin stays, in the app's words; null when it can come off. */
  stays: string | null;
}

const sameWords = (t: string) => t.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

type Row = typeof requirements.$inferSelect;

/**
 * The live rows with an answer cell, in reading order, and the workbook each was read from. A caller
 * that already holds the RFP's live rows in reading order, and the file of each, passes them in.
 */
function rowsAndBooks(db: Db, rfp_id: string, given?: { rows: Row[]; fileOf: Map<string, string | null> }) {
  const rows = (
    given?.rows ??
    db
      .select()
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), ne(requirements.status, REMOVED_STATUS)))
      .orderBy(asc(requirements.ordinal))
      .all()
  ).filter((r) => r.answer_slot);
  // The cell of one workbook: two of the buyer's workbooks may share a sheet name, a cell and the words,
  // and each keeps its own row. The workbook is the file the row was read from, else the file whose bytes
  // the slot names (D-451). A Read again refreshes the slot of the row it meets, not of its twin, so one
  // twin may carry a checksum and the other none (PECO): both still name the same file. A row with neither
  // is its own group, never a twin.
  if (!rows.length) return { rows, bookOf: (r: Row) => `row:${r.requirement_id}` };
  const fileOf = given?.fileOf ?? fileOfRows(db, rfp_id, rows);
  const bySum = new Map(db.select({ id: package_items.package_item_id, sum: package_items.checksum }).from(package_items).where(eq(package_items.rfp_id, rfp_id)).all().map((f) => [f.sum, f.id] as const));
  const bookOf = (r: Row) => {
    const sum = r.answer_slot!.checksum;
    return fileOf.get(r.requirement_id) ?? (sum ? (bySum.get(sum) ?? `sum:${sum}`) : `row:${r.requirement_id}`);
  };
  return { rows, bookOf };
}

const cellOf = (r: Row) => `${r.answer_slot!.sheet}!${r.answer_slot!.cell}`;

/**
 * Each live row's answer cell: the sheet of the workbook it was read from, and the cell. Two rows on one
 * sheet of one workbook at different cells are separate fields (Contact Person in H7, Position Title in
 * H8), however alike their words; Signet never treats them as one question asked again.
 */
export function answerCellsOf(db: Db, rfp_id: string): Map<string, { sheet: string; cell: string }> {
  const { rows, bookOf } = rowsAndBooks(db, rfp_id);
  return new Map(rows.map((r) => [r.requirement_id, { sheet: `${bookOf(r)}|${r.answer_slot!.sheet}`, cell: r.answer_slot!.cell }] as const));
}

/** The twins and the row each repeats, without asking whether any can come off: one query for the answers. */
function pairs(db: Db, rfp_id: string, given?: { rows: Row[]; fileOf: Map<string, string | null> }): Array<{ kept: Row; twin: Row }> {
  const { rows, bookOf } = rowsAndBooks(db, rfp_id, given);
  const byCell = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${bookOf(r)}|${cellOf(r)}`;
    byCell.set(key, [...(byCell.get(key) ?? []), r]);
  }
  const groups = [...byCell.values()].filter((g) => g.length > 1);
  const ids = groups.flat().map((r) => r.requirement_id);
  const answered = new Set(ids.length ? db.select({ id: response_items.requirement_id }).from(response_items).where(inArray(response_items.requirement_id, ids)).all().map((r) => r.id) : []);
  const out: Array<{ kept: Row; twin: Row }> = [];
  for (const group of groups) {
    const kept = group.find((r) => answered.has(r.requirement_id)) ?? group[0];
    // Only the same question twice: other words in one cell are for a person to read.
    for (const r of group) if (r !== kept && sameWords(r.requirement_text) === sameWords(kept.requirement_text)) out.push({ kept, twin: r });
  }
  return out;
}

export function answerCellTwins(db: Db, rfp_id: string): Twin[] {
  return pairs(db, rfp_id).map(({ kept, twin }) => ({
    cell: cellOf(kept),
    kept: { requirement_id: kept.requirement_id, label: kept.source_label },
    twin: { requirement_id: twin.requirement_id, label: twin.source_label },
    stays: staysWhy(db, twin.requirement_id),
  }));
}

/**
 * For Requirements' Listed twice view: each twin's id, and the row it repeats. The view passes the live
 * rows it already read, in reading order, and the file of each, so this adds two small queries at most.
 */
export function twinsOfRows(db: Db, rfp_id: string, rows: Row[], fileOf: Map<string, string | null>): Map<string, { requirement_id: string; label: string | null }> {
  return new Map(pairs(db, rfp_id, { rows, fileOf }).map(({ kept, twin }) => [twin.requirement_id, { requirement_id: kept.requirement_id, label: kept.source_label }] as const));
}

/**
 * For the dry run: rows with the same words for the same sheet and cell that are not twins, because they
 * name different workbooks or none. Each says what it names, so a person sees why they were left alone.
 */
export function answerCellsLeftApart(db: Db, rfp_id: string): Array<{ cell: string; rows: Array<{ requirement_id: string; label: string | null; book: string }> }> {
  const { rows, bookOf } = rowsAndBooks(db, rfp_id);
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${cellOf(r)}|${sameWords(r.requirement_text)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()]
    .filter((g) => g.length > 1 && new Set(g.map(bookOf)).size > 1)
    .map((g) => ({ cell: cellOf(g[0]), rows: g.map((r) => ({ requirement_id: r.requirement_id, label: r.source_label, book: bookOf(r) })) }));
}

function staysWhy(db: Db, requirement_id: string): string | null {
  const d = requirementDependents(db, requirement_id);
  const hangs = hangsOff(d);
  if (hangs) return `${hangs}.`;
  if (d.gate) return "It has a gate.";
  const waiting = db
    .select({ id: proposed_changes.proposed_change_id })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.target_id, requirement_id), eq(proposed_changes.decision, "pending")))
    .get();
  return waiting ? "A change brought back from a file waits on it." : null;
}

/** Takes each twin that can come off the list, as the named person; returns how many came off and the ones that stay. */
export function removeAnswerCellTwins(db: Db, rfp_id: string, actor_id: string): { removed: Twin[]; stayed: Twin[] } {
  const removed: Twin[] = [];
  const stayed: Twin[] = [];
  for (const t of answerCellTwins(db, rfp_id)) {
    if (t.stays) {
      stayed.push(t);
      continue;
    }
    const r = removeRequirement(db, { rfp_id, requirement_id: t.twin.requirement_id, actor_id, reason: `The same question as ${t.kept.label ?? "the row above"}, for the same cell (${t.cell}).` });
    if (r.ok) removed.push(t);
    else stayed.push({ ...t, stays: r.message });
  }
  return { removed, stayed };
}
