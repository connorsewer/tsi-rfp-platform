import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, requirements, response_items } from "@/lib/domain/schema";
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

export function answerCellTwins(db: Db, rfp_id: string): Twin[] {
  const rows = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), ne(requirements.status, REMOVED_STATUS)))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r) => r.answer_slot);
  const answered = new Set(
    rows.length
      ? db.select({ id: response_items.requirement_id }).from(response_items).where(inArray(response_items.requirement_id, rows.map((r) => r.requirement_id))).all().map((r) => r.id)
      : [],
  );
  // The cell of one workbook (D-451: the slot names the exact file it was read from): two of the buyer's
  // workbooks may share a sheet name, a cell and the words, and each keeps its own row.
  // A slot read before D-451 has no checksum: the file its row was read from stands for it, and a row with
  // neither is its own group, never a twin.
  const fileOf = fileOfRows(db, rfp_id, rows);
  const byCell = new Map<string, typeof rows>();
  for (const r of rows) {
    const book = r.answer_slot!.checksum ?? fileOf.get(r.requirement_id) ?? r.requirement_id;
    const key = `${book}|${r.answer_slot!.sheet}!${r.answer_slot!.cell}`;
    byCell.set(key, [...(byCell.get(key) ?? []), r]);
  }
  const out: Twin[] = [];
  for (const group of byCell.values()) {
    if (group.length < 2) continue;
    const cell = `${group[0].answer_slot!.sheet}!${group[0].answer_slot!.cell}`;
    const kept = group.find((r) => answered.has(r.requirement_id)) ?? group[0];
    for (const r of group) {
      if (r === kept) continue;
      // Only the same question twice: other words in one cell are for a person to read.
      if (sameWords(r.requirement_text) !== sameWords(kept.requirement_text)) continue;
      out.push({ cell, kept: { requirement_id: kept.requirement_id, label: kept.source_label }, twin: { requirement_id: r.requirement_id, label: r.source_label }, stays: staysWhy(db, r.requirement_id) });
    }
  }
  return out;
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
