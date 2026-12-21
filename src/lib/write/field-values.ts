/**
 * D-563. The values of a row's other cells in the buyer's spreadsheet, kept on each answer version by cell
 * (`response_items.fields`). Every writer of a new version from an earlier one takes them through `carriedFields`, so
 * a redraft, an edit, a copy or a restore never drops what a person filled in.
 */
import type { requirements, response_items } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "@/lib/extract/outline";

export type FieldValues = Record<string, string>;
export type AnswerField = { cell: string; label: string };
type Requirement = typeof requirements.$inferSelect;
type Answer = typeof response_items.$inferSelect;

/** The fields a new version starts with: the earlier version's, with `change` laid over them. An empty value is no value. */
export function carriedFields(from: { fields?: FieldValues | null } | null | undefined, change?: FieldValues): { fields: FieldValues | null } {
  const next: FieldValues = { ...(from?.fields ?? {}), ...(change ?? {}) };
  for (const [cell, value] of Object.entries(next)) if (!value.trim()) delete next[cell];
  return { fields: Object.keys(next).length ? next : null };
}

/** Whether two versions hold the same field values, whatever order their cells were set in. */
export function sameFields(a: FieldValues | null | undefined, b: FieldValues | null | undefined): boolean {
  const flat = (f: FieldValues | null | undefined) => JSON.stringify(Object.entries(carriedFields({ fields: f }).fields ?? {}).sort(([x], [y]) => x.localeCompare(y)));
  return flat(a) === flat(b);
}

/** The row's other cells to fill, under the buyer's headers; none on a plain row, or a row a person removed. */
export function fieldsOf(r: Pick<Requirement, "answer_slot" | "status">): AnswerField[] {
  if (r.status === REMOVED_STATUS) return [];
  return r.answer_slot?.fields ?? [];
}

/** One field as Draft and Ask show it: the buyer's header, the value on this version, and who set it last and when. */
export interface FieldView extends AnswerField {
  value: string;
  by: string | null;
  at: string | null;
}

/** The row's fields with this version's values; who set each comes from the version's history. */
export function fieldViews(r: Pick<Requirement, "answer_slot" | "status">, a: Pick<Answer, "fields" | "change_history"> | null): FieldView[] {
  return fieldsOf(r).map((f) => {
    const set = a?.change_history.findLast((h) => (h as { field?: string }).field === f.cell);
    return { ...f, value: a?.fields?.[f.cell] ?? "", by: set?.actor_id ?? null, at: set?.at ?? null };
  });
}
