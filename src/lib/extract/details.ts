import { RESPONSE_TYPE } from "@/lib/domain/enums";
import type { requirements } from "@/lib/domain/schema";

/**
 * D-209. The fields the reader sets on a requirement that a person can now correct with the row's words:
 * its category (which routes owners and gates), the kind of answer it takes, its limits, its evaluation
 * weight and the spreadsheet cell its answer fills. Each is optional on an edit: left out, it stays as it is.
 */

/** The categories the reader picks from (AI-TASK-004's prompt), and "general", which a hand-added row starts as. */
export const REQUIREMENT_CATEGORIES = [
  "security",
  "privacy",
  "compliance",
  "legal",
  "contractual",
  "pricing",
  "finance",
  "experience",
  "references",
  "implementation",
  "reporting",
  "operations",
  "staffing",
  "insurance",
  "certification",
  "licensing",
  "geography",
  "submission_condition",
  "instructions",
  "general",
  "other",
] as const;

export interface RequirementDetails {
  category?: string | null;
  response_type?: string | null;
  /** 0 takes it off. */
  character_limit?: number | null;
  page_limit?: number | null;
  evaluation_weight?: number | null;
  /** The answer cell: both blank takes it off; a cell needs its sheet. */
  answer_sheet?: string | null;
  answer_cell?: string | null;
  /** D-563: one of the row's other cells to fill (`answer_slot.fields`), by its cell, taken off the row so nothing is written there. */
  drop_field?: string | null;
}

type Row = Pick<typeof requirements.$inferSelect, "category" | "response_type" | "character_limit" | "page_limit" | "evaluation_weight" | "answer_slot">;
type Slot = NonNullable<Row["answer_slot"]> | null;

/** The columns a details edit writes, as the row stores them. */
export const DETAIL_FIELDS = ["category", "response_type", "character_limit", "page_limit", "evaluation_weight", "answer_slot"] as const;
export type DetailColumns = { category?: string; response_type?: Row["response_type"]; character_limit?: number | null; page_limit?: number | null; evaluation_weight?: number | null; answer_slot?: Slot };

const CELL = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
/** Null and left out both mean "keep it": Ask fills every field, so null can't be the one that clears (0 or blank does). */
const given = <T>(v: T | null | undefined): v is T => v !== undefined && v !== null;

/**
 * The columns the edit would set, or the reason it can't. A category the reader gave that isn't on the list stays
 * acceptable while it is unchanged, so saving the words never trips on it.
 */
export function detailColumns(d: RequirementDetails, row: Row): { ok: true; set: DetailColumns } | { ok: false; message: string } {
  const set: DetailColumns = {};
  if (given(d.category)) {
    const c = d.category.trim();
    if (c !== row.category && !(REQUIREMENT_CATEGORIES as readonly string[]).includes(c)) return { ok: false, message: "Choose a category from the list." };
    set.category = c;
  }
  if (given(d.response_type)) {
    if (!(RESPONSE_TYPE as readonly string[]).includes(d.response_type)) return { ok: false, message: "Choose the kind of answer it takes." };
    set.response_type = d.response_type as Row["response_type"];
  }
  if (given(d.character_limit)) {
    const n = d.character_limit;
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) return { ok: false, message: "A character limit is a whole number, 1 or more." };
    set.character_limit = n || null;
  }
  if (given(d.page_limit)) {
    const n = d.page_limit;
    if (!Number.isFinite(n) || n < 0 || n > 10_000) return { ok: false, message: "A page limit is a number above 0." };
    set.page_limit = n || null;
  }
  if (given(d.evaluation_weight)) {
    const n = d.evaluation_weight;
    if (!Number.isFinite(n) || n < 0 || n > 100) return { ok: false, message: "An evaluation weight is 0 to 100." };
    set.evaluation_weight = n || null;
  }
  if (given(d.answer_sheet) || given(d.answer_cell)) {
    const sheet = d.answer_sheet?.trim() || null;
    const cell = d.answer_cell?.trim().toUpperCase() || null;
    if (!sheet && !cell) set.answer_slot = null;
    else if (!sheet || !cell) return { ok: false, message: "An answer cell needs both its sheet and its cell, like Sheet1 and B12." };
    else if (!CELL.test(cell)) return { ok: false, message: "Write the cell as a column and row, like B12." };
    else if (sheet.length > 100) return { ok: false, message: "That sheet name is too long." };
    else set.answer_slot = { sheet, cell };
  }
  if (given(d.drop_field)) {
    const slot = set.answer_slot === undefined ? row.answer_slot : set.answer_slot;
    const left = slot?.fields?.filter((f) => f.cell !== d.drop_field) ?? [];
    if (!slot?.fields || left.length === slot.fields.length) return { ok: false, message: "That cell is not one this row fills in the buyer's spreadsheet." };
    // The answer column's header names it only beside other cells to fill (D-563).
    const rest = { ...slot };
    delete rest.fields;
    delete rest.label;
    set.answer_slot = left.length ? { ...rest, ...(slot.label ? { label: slot.label } : {}), fields: left } : rest;
  }
  return { ok: true, set };
}

/** The row's detail columns as they stand, for an event's before. */
export const detailsOf = (row: Row): Required<DetailColumns> => ({
  category: row.category,
  response_type: row.response_type,
  character_limit: row.character_limit,
  page_limit: row.page_limit,
  evaluation_weight: row.evaluation_weight,
  answer_slot: row.answer_slot ?? null,
});

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Of the columns an edit sets, the ones that differ from the row. */
export const changedDetails = (set: DetailColumns, row: Row): Array<keyof DetailColumns> =>
  (Object.keys(set) as Array<keyof DetailColumns>).filter((k) => !same(set[k], detailsOf(row)[k]));
