import { and, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { rowNamer } from "@/lib/extract/row-name";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { COST_WORDS, costLabel, costWords, MARK_WORDS, markInFile, markWord, SHEET_MARKS, type SheetMark, type SlotMarks } from "./sheet-mark-words";

export { costLabel, MARK_WORDS, markInFile, markWord, SHEET_MARKS, type SheetMark };

/**
 * D-451. The X marks a buyer's spreadsheet asks for beside each answer (NJNG Appendix 1: YES (PARTIAL),
 * YES (FULLY), NO, and ADDITIONAL COST). Each mark is a compliance claim, so only a person's press sets
 * it. Ask may propose a mark on a card the person presses; it never sets Additional cost and never
 * clears a mark. The cells come from the reader (`answer_slot.marks`), so nothing here opens a file.
 */

type Requirement = typeof requirements.$inferSelect;
type Said = { ok: boolean; message: string };


/**
 * The row's X cells, when the reader found the buyer's mark columns for it. A row a person removed (or joined into
 * another) has none: nobody sees it to change its mark, so its cells stay as the buyer's file has them and Export
 * does not count it.
 */
export function marksOf(r: Pick<Requirement, "answer_slot" | "status">): SlotMarks | null {
  if (r.status === REMOVED_STATUS) return null;
  return r.answer_slot?.marks ?? null;
}

/** The row, when it has the buyer's mark columns; otherwise the words that say why not. */
export function markRow(db: Db, rfp_id: string, requirement_id: string): Requirement | { refusal: string } {
  const named = rowNamer(db, rfp_id);
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, requirement_id), eq(requirements.rfp_id, rfp_id))).get();
  if (!r) return { refusal: "That question is gone. Reload the page and try again." };
  if (!marksOf(r)) return { refusal: `${named(r)} has no mark columns in the buyer's spreadsheet.` };
  return r;
}

/** The words that say this row's sheet has no column for that mark (a two-mark sheet has no "Yes, partly"); null when it has one. */
export function missingMark(name: string, m: SlotMarks, mark: SheetMark): string | null {
  return m[mark] ? null : `The buyer's spreadsheet has no ${MARK_WORDS[mark]} column for ${name}.`;
}

/** A person chooses the row's X, or (`mark` null, a person only) takes it off. Exactly one of the three, by the input's type. `suggested`: the press was Use this on Signet's suggestion (D-593). */
export function setSheetMark(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; mark: SheetMark | null; suggested?: { mark: SheetMark; ai_run_id: string } }): Said {
  const named = rowNamer(db, input.rfp_id);
  const r = markRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const m = marksOf(r)!;
  const gone = input.mark && missingMark(named(r), m, input.mark);
  if (gone) return { ok: false, message: gone };
  if (r.sheet_mark === input.mark) return { ok: true, message: input.mark ? `${named(r)} is already marked ${markWord(m, input.mark)}.` : `${named(r)} has no mark.` };
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(requirements)
      .set({ sheet_mark: input.mark, sheet_mark_by: input.mark ? principal.actor_id : null, sheet_mark_at: input.mark ? at : null })
      .where(eq(requirements.requirement_id, r.requirement_id))
      .run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.sheet_mark_set",
      previous_state: r.sheet_mark,
      new_state: input.mark,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { label: r.source_label, before: r.sheet_mark, after: input.mark, was_by: r.sheet_mark_by, was_at: r.sheet_mark_at, ...(input.suggested ? { suggested: input.suggested } : {}) },
    });
  });
  return { ok: true, message: input.mark ? `${named(r)} is marked ${markWord(m, input.mark)} in the buyer's spreadsheet.` : `${named(r)} has no mark now.` };
}

/** A person answers the buyer's Additional cost column, or (`cost` null) takes the answer off so the cell stays empty. */
export function setSheetCost(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; cost: boolean | null }): Said {
  const named = rowNamer(db, input.rfp_id);
  const r = markRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const m = marksOf(r)!;
  if (!m.cost) return { ok: false, message: `The buyer's spreadsheet has no ${COST_WORDS.toLowerCase()} column for ${named(r)}.` };
  if (r.sheet_cost === input.cost) return { ok: true, message: `${named(r)} already says ${input.cost === null ? "nothing" : costWords(input.cost)}.` };
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(requirements)
      .set({ sheet_cost: input.cost, sheet_cost_by: input.cost === null ? null : principal.actor_id, sheet_cost_at: input.cost === null ? null : at })
      .where(eq(requirements.requirement_id, r.requirement_id))
      .run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.sheet_cost_set",
      previous_state: r.sheet_cost === null ? null : String(r.sheet_cost),
      new_state: input.cost === null ? null : String(input.cost),
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { label: r.source_label, before: r.sheet_cost, after: input.cost, was_by: r.sheet_cost_by, was_at: r.sheet_cost_at },
    });
  });
  return { ok: true, message: `${named(r)} says ${input.cost === null ? "nothing" : costWords(input.cost)} for ${costLabel(m)}.` };
}


/** The mark cells to write for one row: an X in the chosen column (or its word in a one-cell mark) and in cost when Yes; the other cells empty. Nothing for a row with no mark and no cost. */
export function markWrites(r: Pick<Requirement, "answer_slot" | "sheet_mark" | "sheet_cost" | "status">): Array<{ cell: string; text: string }> {
  const m = marksOf(r);
  if (!m) return [];
  const out = markOnlyWrites(r);
  // An empty Additional cost writes nothing to the cell: the buyer's file keeps what it had there.
  if (m.cost && r.sheet_cost !== null) out.push({ cell: m.cost, text: r.sheet_cost ? "X" : "" });
  return out;
}

/** The mark's own cells only, never Additional cost: what a working copy carries (D-593), since cost is a line act that never comes back from a file. */
export function markOnlyWrites(r: Pick<Requirement, "answer_slot" | "sheet_mark" | "status">): Array<{ cell: string; text: string }> {
  const m = marksOf(r);
  if (!m || !r.sheet_mark) return [];
  // D-593: a one-cell mark takes the chosen word from the buyer's own list, so the cell's dropdown still accepts it.
  // A mark the list no longer has (the file was read again) writes nothing: Export counts the row as unmarked.
  if (m.one_cell) {
    const cell = m[r.sheet_mark];
    return cell ? [{ cell, text: markWord(m, r.sheet_mark) }] : [];
  }
  return SHEET_MARKS.flatMap((k) => (m[k] ? [{ cell: m[k]!, text: k === r.sheet_mark ? "X" : "" }] : []));
}

/** The row's mark cells, each once: one on a one-cell mark, one per column otherwise. */
export function markCells(m: SlotMarks): string[] {
  return [...new Set(SHEET_MARKS.flatMap((k) => (m[k] ? [m[k]!] : [])))];
}

const sameWord = (a: string) => a.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * D-593: the mark a row's cells hold in a file, the inverse of `markOnlyWrites`. Null when every mark cell is empty.
 * "unreadable" when Signet cannot read one mark there: two Xs, something other than an X, or a word not on the buyer's list.
 */
export function markIn(m: SlotMarks, text: (cell: string) => string): SheetMark | null | "unreadable" {
  if (m.one_cell) {
    const w = sameWord(text(m.fully));
    if (!w) return null;
    return SHEET_MARKS.find((k) => m[k] && sameWord(markWord(m, k)) === w) ?? "unreadable";
  }
  const held = SHEET_MARKS.filter((k) => m[k] && text(m[k]!).trim());
  if (!held.length) return null;
  return held.length === 1 && /^x$/i.test(text(m[held[0]]!).trim()) ? held[0] : "unreadable";
}

/** Export's check list: rows with mark cells and no mark, and marked rows whose Additional cost is not answered. */
export function markGaps(rows: Array<Pick<Requirement, "answer_slot" | "sheet_mark" | "sheet_cost" | "status">>): { unmarked: number; no_cost: number } {
  let unmarked = 0;
  let no_cost = 0;
  for (const r of rows) {
    const m = marksOf(r);
    if (!m) continue;
    if (!r.sheet_mark) unmarked++;
    else if (m.cost && r.sheet_cost === null) no_cost++;
  }
  return { unmarked, no_cost };
}
