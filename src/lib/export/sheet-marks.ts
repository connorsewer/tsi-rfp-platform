import { and, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import type { SHEET_MARK } from "@/lib/domain/enums";
import { requirements } from "@/lib/domain/schema";
import { named } from "@/lib/extract/requirement-previews";
import { COST_WORDS, costLabel, type SlotMarks } from "./sheet-mark-words";

export { costLabel };

/**
 * D-451. The X marks a buyer's spreadsheet asks for beside each answer (NJNG Appendix 1: YES (PARTIAL),
 * YES (FULLY), NO, and ADDITIONAL COST). Each mark is a compliance claim, so only a person's press sets
 * it. Ask may propose a mark on a card the person presses; it never sets Additional cost and never
 * clears a mark. The cells come from the reader (`answer_slot.marks`), so nothing here opens a file.
 */

export type SheetMark = (typeof SHEET_MARK)[number];
type Requirement = typeof requirements.$inferSelect;
type Said = { ok: boolean; message: string };

/** The words a person sees for each mark, in the buyer's column order. */
export const MARK_WORDS: Record<SheetMark, string> = { partial: "Yes, partly", fully: "Yes, fully", no: "No" };
export const SHEET_MARKS: SheetMark[] = ["partial", "fully", "no"];

/** The row's X cells, when the reader found the buyer's mark columns for it. */
export function marksOf(r: Pick<Requirement, "answer_slot">): SlotMarks | null {
  return r.answer_slot?.marks ?? null;
}

function markRow(db: Db, rfp_id: string, requirement_id: string): Requirement | { refusal: string } {
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, requirement_id), eq(requirements.rfp_id, rfp_id))).get();
  if (!r) return { refusal: "That question is gone. Reload the page and try again." };
  if (!marksOf(r)) return { refusal: `${named(r)} has no mark columns in the buyer's spreadsheet.` };
  return r;
}

/** A person chooses the row's X, or (`mark` null, a person only) takes it off. Exactly one of the three, by the input's type. */
export function setSheetMark(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; mark: SheetMark | null }): Said {
  const r = markRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  if (r.sheet_mark === input.mark) return { ok: true, message: input.mark ? `${named(r)} is already marked ${MARK_WORDS[input.mark]}.` : `${named(r)} has no mark.` };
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
      metadata: { label: r.source_label, before: r.sheet_mark, after: input.mark, was_by: r.sheet_mark_by, was_at: r.sheet_mark_at },
    });
  });
  return { ok: true, message: input.mark ? `${named(r)} is marked ${MARK_WORDS[input.mark]} in the buyer's spreadsheet.` : `${named(r)} has no mark now.` };
}

/** A person answers the buyer's Additional cost column, or (`cost` null) takes the answer off so the cell stays empty. */
export function setSheetCost(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; cost: boolean | null }): Said {
  const r = markRow(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const m = marksOf(r)!;
  if (!m.cost) return { ok: false, message: `The buyer's spreadsheet has no ${COST_WORDS.toLowerCase()} column for ${named(r)}.` };
  if (r.sheet_cost === input.cost) return { ok: true, message: `${named(r)} already says ${costWords(input.cost)}.` };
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
  return { ok: true, message: `${named(r)} says ${costWords(input.cost)} for ${costLabel(m)}.` };
}

function costWords(c: boolean | null): string {
  return c === null ? "nothing" : c ? "Yes" : "No";
}

/** The X cells to write for one row: an X in the chosen column and in cost when Yes; the other cells empty. Nothing for a row with no mark and no cost. */
export function markWrites(r: Pick<Requirement, "answer_slot" | "sheet_mark" | "sheet_cost">): Array<{ cell: string; text: string }> {
  const m = marksOf(r);
  if (!m) return [];
  const out: Array<{ cell: string; text: string }> = [];
  if (r.sheet_mark) for (const k of SHEET_MARKS) out.push({ cell: m[k], text: k === r.sheet_mark ? "X" : "" });
  // An empty Additional cost writes nothing to the cell: the buyer's file keeps what it had there.
  if (m.cost && r.sheet_cost !== null) out.push({ cell: m.cost, text: r.sheet_cost ? "X" : "" });
  return out;
}

/** Export's check list: rows with mark cells and no mark, and marked rows whose Additional cost is not answered. */
export function markGaps(rows: Array<Pick<Requirement, "answer_slot" | "sheet_mark" | "sheet_cost">>): { unmarked: number; no_cost: number } {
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
