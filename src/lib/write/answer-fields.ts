import { and, desc, eq } from "drizzle-orm";
import type { ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { alreadyReversed } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { currentResponse, nextVersionNumber } from "@/lib/domain/latest-version";
import { requirements, workflow_events, type response_items } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { answerVersion, NO_QUESTION, questionOf, versionOf } from "@/lib/draft/drafting-previews";
import { editRequirement } from "@/lib/extract/edit";
import { REQUIREMENT_REVERSERS } from "@/lib/extract/requirement-undo";
import { changeField } from "@/lib/review/states";
import { clipAtWord } from "@/lib/text/clip";
import { carriedFields, fieldsOf, type AnswerField, type FieldValues } from "./field-values";
import { rowNamer } from "@/lib/extract/row-name";

export { fieldsOf, fieldViews, type AnswerField, type FieldView } from "./field-values";

/**
 * D-563. A buyer's spreadsheet row can ask for more than one cell: a references grid ("REFERENCE #2", "REFERENCE #3"),
 * or a field beside the answer ("Fee Structure & Rate"). The reader names each under the buyer's header
 * (`requirements.answer_slot.fields`); each answer version holds their values by cell (`response_items.fields`).
 * A header like "Notes" cannot be read either way, so every field is shown as found, and a person can take one off the
 * row; nothing is then written to that cell, and a read of the file again leaves it off.
 */

type Requirement = typeof requirements.$inferSelect;
type Answer = typeof response_items.$inferSelect;
type Said = { ok: boolean; message: string };

/** The most characters one cell of a spreadsheet holds. */
export const FIELD_MAX_CHARS = 32_000;

/** "REFERENCE #2 (C4)": a field as an act's sentence names it. */
const fieldName = (f: AnswerField) => `${f.label} (${f.cell})`;

/** The question, its newest answer and the field, or the sentence that says why not. */
function fieldOn(db: Db, i: { rfp_id: string; requirement_id: string; version: number; cell: string }): { q: Requirement; a: Answer; field: AnswerField } | string {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return found;
  const { q } = found;
  // The last write wins: a value lands on the newest version, which keeps whatever else was saved since.
  const a = currentResponse(db, q.requirement_id)!;
  const field = fieldsOf(q).find((f) => f.cell === i.cell);
  if (!field) return `${named(q)} has no cell ${i.cell} to fill in the buyer's spreadsheet.`;
  return { q, a, field };
}

/** The card for setting one field: what goes in which of the buyer's cells, as which version. */
export function fieldSetPreview(db: Db, i: { rfp_id: string; requirement_id: string; version: number; cell: string; value: string }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const on = fieldOn(db, i);
  if (typeof on === "string") return refuse("invalid_input", on);
  const { q, a, field } = on;
  const before = a.fields?.[field.cell] ?? "";
  const after = i.value.trim();
  if (before === after) return refuse("invalid_input", `${field.label} for ${named(q)} already says that.`);
  return {
    // The card shows the value now in the cell beside the new one, as a change of any other value does.
    says: !after
      ? `Empty ${fieldName(field)} for ${named(q)}, now “${clipAtWord(before, 120)}”, as version ${nextVersionNumber(db, a, a.version)}`
      : before
        ? `Change ${fieldName(field)} for ${named(q)} from “${clipAtWord(before, 120)}” to “${clipAtWord(after, 120)}”, as version ${nextVersionNumber(db, a, a.version)}`
        : `Put “${clipAtWord(after, 120)}” in ${fieldName(field)} for ${named(q)}, which is empty now, as version ${nextVersionNumber(db, a, a.version)}`,
    shows: { question: named(q), field: field.label, cell: field.cell, before, after },
    versions: { ...answerVersion(q, a), [`response_items:${a.response_item_id}`]: digest(a.version, a.fields ?? null) },
    // The field's name is the buyer's header.
    from: "buyer_file",
  };
}

/** A person sets one field's value on the newest version: the answer's next version, as an edit of its words is. */
export function setAnswerField(db: Db, principal: Principal, i: { rfp_id: string; requirement_id: string; version: number; cell: string; value: string }): Said & { version?: number } {
  const named = rowNamer(db, i.rfp_id);
  const on = fieldOn(db, i);
  if (typeof on === "string") return { ok: false, message: on };
  const { q, a, field } = on;
  const value = i.value.trim();
  const r = changeField(db, { response_item_id: a.response_item_id, actor_id: principal.actor_id, field: { ...field, value }, correlation_id: principal.correlation_id });
  if (!r.ok) return { ok: false, message: r.error };
  return { ok: true, version: r.response_item.version, message: value ? `Saved ${field.label} for ${named(q)} as version ${r.response_item.version}.` : `Emptied ${field.label} for ${named(q)} as version ${r.response_item.version}.` };
}

/** The card for taking a field off its row. */
export function fieldOffPreview(db: Db, i: { rfp_id: string; requirement_id: string; cell: string }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const q = questionOf(db, i.rfp_id, i.requirement_id);
  if (!q) return refuse("invalid_input", NO_QUESTION);
  const field = fieldsOf(q).find((f) => f.cell === i.cell);
  if (!field) return refuse("invalid_input", `${named(q)} has no cell ${i.cell} to fill in the buyer's spreadsheet.`);
  return {
    says: `Take ${fieldName(field)} off ${named(q)}, so Signet writes nothing in that cell of the buyer's spreadsheet`,
    shows: { question: named(q), field: field.label, cell: field.cell },
    versions: { [`requirements:${q.requirement_id}`]: digest(q.answer_slot) },
    from: "buyer_file",
  };
}

/**
 * A person takes one field off the row, by the row's own correction (`editRequirement`), so the record says a person set
 * the row's cells and a read of the file again never puts it back. The value stays on the answer, for Undo.
 */
export function takeFieldOff(db: Db, principal: Principal, i: { rfp_id: string; requirement_id: string; cell: string }): Said & { batch?: string } {
  const named = rowNamer(db, i.rfp_id);
  const q = questionOf(db, i.rfp_id, i.requirement_id);
  if (!q) return { ok: false, message: NO_QUESTION };
  const field = fieldsOf(q).find((f) => f.cell === i.cell);
  if (!field) return { ok: false, message: `${named(q)} has no cell ${i.cell} to fill in the buyer's spreadsheet.` };
  const r = editRequirement(db, {
    rfp_id: i.rfp_id,
    requirement_id: q.requirement_id,
    actor_id: principal.actor_id,
    via: principal.via,
    text: q.requirement_text,
    label: q.source_label,
    mandatory_level: q.mandatory_level,
    kind: q.kind,
    heading_level: q.heading_level,
    drop_field: field.cell,
  });
  if (!r.ok) return { ok: false, message: r.message };
  return { ok: true, batch: r.batch, message: `${field.label} is off ${named(q)}. Signet writes nothing in that cell.` };
}

/** The reason a field put back carries, which Activity shows beside it. */
export const FIELD_BACK = "Undo put this cell back on the row.";

/** The page's Undo of Take off: the row's cells as they were, by the reverser Undo this turn uses. */
export function putFieldBack(db: Db, principal: Principal, i: { rfp_id: string; batch: string }): Said {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, i.rfp_id), eq(workflow_events.correlation_id, i.batch), eq(workflow_events.event_type, "requirement.edited")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  // Only a cell taken off goes back this way: any other correction to the row has its own Undo.
  const changed = (e?.metadata as { changed?: unknown } | null)?.changed;
  if (!e || !Array.isArray(changed) || changed.length !== 1 || changed[0] !== "answer_slot") return { ok: false, message: "There is no cell to put back." };
  if (alreadyReversed(db, i.rfp_id, e.event_id)) return { ok: false, message: "That cell is already back on the row." };
  const done = db.transaction((tx) => REQUIREMENT_REVERSERS["requirement.edited"](txDb(tx), e, { principal, undoes_turn: i.batch, reason: FIELD_BACK }));
  return done.ok ? { ok: true, message: "Put the cell back on the row." } : { ok: false, message: done.why };
}

/** What the fill writes for one row's fields: each field still on the row whose value is not empty. */
export function fieldWrites(r: Pick<Requirement, "answer_slot" | "status">, a: Pick<Answer, "fields">): Array<AnswerField & { text: string }> {
  const values = carriedFields(a).fields ?? {};
  return fieldsOf(r).flatMap((f) => (values[f.cell] ? [{ ...f, text: values[f.cell].trim() }] : []));
}

/** Export's check list: rows with a field to fill whose newest answer leaves one empty. It never stops a download (D-545). */
export function fieldGaps(rows: Array<Pick<Requirement, "requirement_id" | "answer_slot" | "status">>, latest: ReadonlyMap<string, Pick<Answer, "fields" | "response_text">>): number {
  return rows.filter((r) => {
    // A row with no answer yet is counted as open already; this counts answered rows only.
    if (!latest.get(r.requirement_id)?.response_text?.trim()) return false;
    const values: FieldValues = carriedFields(latest.get(r.requirement_id)).fields ?? {};
    return fieldsOf(r).some((f) => !values[f.cell]);
  }).length;
}
