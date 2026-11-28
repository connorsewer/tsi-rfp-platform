import type { requirements } from "@/lib/domain/schema";
import type { SHEET_MARK } from "@/lib/domain/enums";

/**
 * D-451. The words for the X marks in a buyer's spreadsheet, with no other imports, so a view can name
 * them without pulling in the acts that set them.
 */
type Requirement = typeof requirements.$inferSelect;
export type SlotMarks = NonNullable<NonNullable<Requirement["answer_slot"]>["marks"]>;

/** Said when the cost column has no header words the reader kept. */
export const COST_WORDS = "Additional cost";

/** The cost column's label, in the buyer's own words. */
export function costLabel(m: SlotMarks): string {
  return m.cost_label?.trim() || COST_WORDS;
}

export type SheetMark = (typeof SHEET_MARK)[number];

/** The words a person sees for each mark, in the buyer's column order. */
export const MARK_WORDS: Record<SheetMark, string> = { partial: "Yes, partly", fully: "Yes, fully", no: "No" };
export const SHEET_MARKS: SheetMark[] = ["partial", "fully", "no"];

/** The marks this row's sheet has, in the buyer's column order, each in the buyer's words when the reader kept them. */
export function markChoices(m: SlotMarks): Array<{ value: SheetMark; label: string }> {
  const col = (cell: string) => {
    const letters = /^[A-Z]+/i.exec(cell)?.[0].toUpperCase() ?? "";
    return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  };
  return SHEET_MARKS.flatMap((value) => {
    const cell = m[value];
    return cell ? [{ value, label: markWord(m, value), at: col(cell) }] : [];
  })
    .sort((a, b) => a.at - b.at)
    .map(({ value, label }) => ({ value, label }));
}

/** One mark's words for this row: the buyer's header for a two-mark sheet, else Signet's words. */
export function markWord(m: SlotMarks | null, mark: SheetMark): string {
  return (mark !== "partial" ? m?.words?.[mark] : undefined) ?? MARK_WORDS[mark];
}

/** The words for an Additional cost answer; null is no answer yet. */
export function costWords(c: boolean | null): string {
  return c === null ? "Not answered" : c ? "Yes" : "No";
}
