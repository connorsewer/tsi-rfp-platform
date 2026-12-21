import { and, eq, isNotNull } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { sheetMarkSuggesterTask } from "@/lib/ai-gateway/tasks/sheet-mark-suggester";
import type { Db } from "@/lib/domain/db";
import { currentResponse, latestResponses } from "@/lib/domain/latest-version";
import { requirements } from "@/lib/domain/schema";
import { markChoices } from "@/lib/export/sheet-mark-words";
import { marksOf, markWord, setSheetMark, type SheetMark } from "@/lib/export/sheet-marks";
import type { SlotMarks } from "@/lib/export/sheet-mark-words";
import { rowNamer } from "@/lib/extract/row-name";
import { stripMarkers } from "./citations";
import { isCurrent, quoteIn, sameWords, suggestionHash, type Suggestion } from "./suggested-value";

/**
 * D-593 PR C. Signet suggests the mark a buyer's spreadsheet asks for beside an answer (X columns D-451, a Meets pair D-562,
 * a one-cell list D-593); a person presses Use this mark, which is the same act as pressing the mark. The suggestion is read from
 * the answer the buyer reads and kept beside the mark (`requirements.sheet_mark_suggested`), never in the file. Its hash is
 * the answer's words without citation markers plus the row's mark choices in the buyer's words, so an edited answer or a
 * file read again with other choices makes it old. A person's mark always wins: with a mark set, there is no Use this mark.
 */

type Requirement = typeof requirements.$inferSelect;
type Said = { ok: boolean; message: string };
export type MarkSuggestion = NonNullable<Requirement["sheet_mark_suggested"]>;

/** The start of what a person reads when the AI named a mark but its quote is not in the answer, so nothing is kept. */
export const NOT_BACKED = "Signet could not find the words";
export const NO_SUGGESTION = "There is no suggested mark for this question.";
export const SUGGESTION_OLD = "The answer changed after Signet suggested this mark. Press Suggest again.";

/** The answer's words as the hash reads them: no citation markers, spacing and case aside. */
function answerWords(text: string): string {
  return sameWords(stripMarkers(text)).replace(/\s+([.,;:!?])/g, "$1");
}

/** The hash a suggestion for this answer and these mark choices carries. */
export function markHash(answer: string, m: SlotMarks): string {
  return suggestionHash("sheet_mark", [answerWords(answer), ...markChoices(m).map((c) => `${c.value}=${c.label}`)]);
}

/**
 * What the app keeps of the AI's reply, or null to drop it. A mark the row's sheet does not have becomes null (the answer
 * says nothing the buyer can read as a mark here); a mark whose quote is not in the answer is dropped.
 */
export function keptSuggestion(out: { mark: SheetMark | null; reason: string; quote: string }, m: SlotMarks, answer: string): Pick<MarkSuggestion, "mark" | "reason" | "quote"> | null {
  if (!out.mark || !m[out.mark]) return { mark: null, reason: out.reason.trim(), quote: "" };
  if (!quoteIn(out.quote, stripMarkers(answer))) return null;
  return { mark: out.mark, reason: out.reason.trim(), quote: out.quote.trim() };
}

export interface MarkSuggestionView {
  mark: SheetMark | null;
  /** The mark in the buyer's words. */
  word: string | null;
  reason: string;
  quote: string;
  /** Read from the answer and choices as they are now. */
  current: boolean;
  hash: string;
  /** A person's mark is set: no Use this mark. */
  marked: boolean;
}

/** What Draft shows under the mark control; null when there is nothing to show. */
export function suggestionView(r: Pick<Requirement, "answer_slot" | "status" | "sheet_mark" | "sheet_mark_suggested">, answer: string | null): MarkSuggestionView | null {
  const m = marksOf(r);
  const s = r.sheet_mark_suggested;
  if (!m || !s || answer == null) return null;
  return { mark: s.mark, word: s.mark ? markWord(m, s.mark) : null, reason: s.reason, quote: s.quote, current: isCurrent(s, markHash(answer, m)), hash: s.hash, marked: !!r.sheet_mark };
}

/** Whether the row wants a suggestion: mark cells, no person's mark, an answer, and no suggestion for these words. */
export function wantsSuggestion(r: Pick<Requirement, "answer_slot" | "status" | "sheet_mark" | "sheet_mark_suggested">, answer: string | null | undefined): boolean {
  const m = marksOf(r);
  if (!m || r.sheet_mark || !answer?.trim()) return false;
  return !isCurrent(r.sheet_mark_suggested as Suggestion | null, markHash(answer, m));
}

/** The rows of an RFP that want a suggestion, in the RFP's order. The answers are read in one query. */
export function rowsToSuggest(db: Db, rfp_id: string, answers: Map<string, { response_text: string }> = latestResponses(db, rfp_id)): string[] {
  const rows = db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp_id), isNotNull(requirements.answer_slot))).orderBy(requirements.ordinal).all();
  return rows.filter((r) => wantsSuggestion(r, answers.get(r.requirement_id)?.response_text)).map((r) => r.requirement_id);
}

/** Export's count: rows with no mark whose current suggestion names one. `answers` holds each row's newest answer (one query). */
export function suggestedUnmarked(rows: Array<Pick<Requirement, "requirement_id" | "answer_slot" | "status" | "sheet_mark" | "sheet_mark_suggested">>, answers: Map<string, { response_text: string }>): number {
  let n = 0;
  for (const r of rows) {
    if (r.sheet_mark || !r.sheet_mark_suggested?.mark) continue;
    if (suggestionView(r, answers.get(r.requirement_id)?.response_text ?? null)?.current) n++;
  }
  return n;
}

/**
 * One row's suggestion, read now. Refused for a row a person has marked, a row with no mark cells or no answer, and a row
 * whose suggestion is already for these words. The hash is the one read before the call: an answer edited during it leaves
 * the suggestion old, never wrong.
 */
export async function suggestMark(db: Db, gateway: AiGateway, input: { rfp_id: string; requirement_id: string; correlation_id: string }): Promise<Said & { mark?: SheetMark }> {
  const named = rowNamer(db, input.rfp_id);
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, input.requirement_id), eq(requirements.rfp_id, input.rfp_id))).get();
  if (!r) return { ok: false, message: "That question is gone. Reload the page and try again." };
  const m = marksOf(r);
  if (!m) return { ok: false, message: `${named(r)} has no mark columns in the buyer's spreadsheet.` };
  if (r.sheet_mark) return { ok: false, message: `${named(r)} is already marked ${markWord(m, r.sheet_mark)}.` };
  const answer = currentResponse(db, r.requirement_id)?.response_text ?? "";
  if (!answer.trim()) return { ok: false, message: `${named(r)} has no answer to read yet.` };
  const hash = markHash(answer, m);
  if (isCurrent(r.sheet_mark_suggested, hash)) return { ok: true, message: `Signet already suggested a mark for ${named(r)}.` };

  const run = await gateway.generate(
    sheetMarkSuggesterTask,
    {
      requirement_id: r.requirement_id,
      requirement_text: r.requirement_text,
      choices: markChoices(m).map((c) => ({ mark: c.value, words: c.label })),
      answer: { source_object_type: "current_answer", source_object_id: r.requirement_id, text: stripMarkers(answer) },
    },
    { rfp_id: input.rfp_id, correlation_id: input.correlation_id },
  );
  if (run.output.status !== "ok" || !run.output.result) return { ok: false, message: run.output.failure?.summary?.trim() || "Signet could not suggest a mark." };
  const kept = keptSuggestion(run.output.result, m, answer);
  // A mark whose quote is not in the answer is not kept, and nothing is stored: the row still offers Suggest a mark.
  if (!kept) return { ok: false, message: `${NOT_BACKED} in the answer to ${named(r)} that support a mark. Choose the mark yourself, or press Suggest again.` };
  db.update(requirements)
    .set({ sheet_mark_suggested: { ...kept, hash, ai_run_id: run.ai_run_id, at: new Date().toISOString() } })
    .where(eq(requirements.requirement_id, r.requirement_id))
    .run();
  return kept.mark ? { ok: true, message: `Signet suggests ${markWord(m, kept.mark)} for ${named(r)}.`, mark: kept.mark } : { ok: true, message: `The answer to ${named(r)} does not say which mark fits.` };
}

/** Every row that wants a suggestion, one call each. `suggested` counts only rows given a mark. A failed row is left for the next run. */
export async function suggestMarks(db: Db, gateway: AiGateway, input: { rfp_id: string; correlation_id: string; only?: string[] }): Promise<{ suggested: number; tried: number }> {
  const only = input.only ? new Set(input.only) : null;
  const ids = rowsToSuggest(db, input.rfp_id).filter((id) => !only || only.has(id));
  let suggested = 0;
  for (const requirement_id of ids) {
    const said = await suggestMark(db, gateway, { rfp_id: input.rfp_id, requirement_id, correlation_id: input.correlation_id });
    if (said.mark) suggested++;
  }
  return { suggested, tried: ids.length };
}

/**
 * A person's Use this mark: the same act as pressing the mark, with the suggestion named on its record. Refused when there is no
 * suggested mark, when the answer or choices changed since (the hash the person saw), or when the row is marked already.
 */
export function takeSuggestedMark(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; hash: string }): Said {
  const named = rowNamer(db, input.rfp_id);
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, input.requirement_id), eq(requirements.rfp_id, input.rfp_id))).get();
  const m = r && marksOf(r);
  const s = r?.sheet_mark_suggested;
  if (!r || !m || !s?.mark) return { ok: false, message: NO_SUGGESTION };
  if (r.sheet_mark) return { ok: false, message: `${named(r)} is already marked ${markWord(m, r.sheet_mark)}.` };
  const answer = currentResponse(db, r.requirement_id)?.response_text ?? "";
  if (s.hash !== input.hash || markHash(answer, m) !== input.hash) return { ok: false, message: SUGGESTION_OLD };
  return setSheetMark(db, principal, { rfp_id: input.rfp_id, requirement_id: r.requirement_id, mark: s.mark, suggested: { mark: s.mark, ai_run_id: s.ai_run_id } });
}
