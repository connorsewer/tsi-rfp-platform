"use server";

import { serverAction } from "@/lib/actions/server";
import type { DecisionInput } from "@/lib/changes/proposed";
import { getDb } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";

/**
 * The Draft page's buttons. Each act is defined once in `lib/draft/drafting-actions.ts` and
 * `lib/draft/draft-actions.ts`; these keep the arguments the page hands over
 * and turn them into the definition's input.
 */

export interface DraftActionResult {
  ok: boolean;
  message: string;
}

/** The question and version a page's version id names, as the definitions take them. */
function versionAt(response_item_id: string) {
  const row = getDb().select({ requirement_id: response_items.requirement_id, version: response_items.version }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  return { requirement_id: row?.requirement_id ?? "", version: row?.version ?? null };
}

/** Draft one answer. The checks then read every claim back in the background. */
export const draftOneAnswer = serverAction("answer_draft", (rfp_id: string, requirement_id?: string) => ({ rfp_id, requirement_id: requirement_id ?? "" }));

/**
 * Starts drafting every question still without a draft and returns at once. The run
 * takes minutes, so it goes on without the request; the page reads the `jobs` row and offers Stop.
 * One definition with Ask's card (`lib/draft/draft-actions.ts`), charged to the person who pressed it (D-182).
 */
export const draftRemainingAnswers = serverAction("draft_all", (rfp_id: string) => ({ rfp_id }));

/** Ends the drafting run after the draft in progress. What it drafted stays. */
export const stopDraftingRun = serverAction("draft_all_stop", (rfp_id: string) => ({ rfp_id }));
/** D-506 step 2: withdraws what the newest first-drafts run wrote that nobody changed since. */
export const takeBackFirstDrafts = serverAction("take_back_first_drafts", (rfp_id: string) => ({ rfp_id }));
/** D-506b: brings back what Take back the first drafts withdrew, where the question has room for it. */
export const putBackFirstDrafts = serverAction("put_back_first_drafts", (rfp_id: string) => ({ rfp_id }));

/** D-025: matched questions start from what was sent to this client last time. No model call. */
export const startFromLastTimeAction = serverAction("answer_reuse_last_time", (rfp_id: string) => ({ rfp_id }));

/** Approves every clean answer, each on its own record; re-read at the moment of approval. */
export const approveCleanAnswersAction = serverAction("answer_approve_clean", (rfp_id: string) => ({ rfp_id }));
/** D-530: one section's clean answers, from its heading on the Document page; held for Undo before it is sent. */
export const approveSectionCleanAction = serverAction("answer_approve_clean", (rfp_id: string, section_id: string) => ({ rfp_id, section_id }));

/** D-115. Revise with a note: the next version of the answer as it stands. The checks read it after, as after a draft. */
export const reviseAnswer = serverAction("answer_revise_version", (rfp_id: string, fd: FormData) => ({ rfp_id, requirement_id: String(fd.get("requirement_id") ?? ""), note: String(fd.get("note") ?? "") }));

/** D-115. Undo a revision: the version it revised comes back as the next version. */
export const undoRevision = serverAction("answer_restore_version", (rfp_id: string, response_item_id: string) => ({ rfp_id, ...versionAt(response_item_id) }));

/** D-124. This question's next version from the answer to the question it repeats. No model call. */
export const copySameAnswerAction = serverAction("answer_copy_same", (input: { rfp_id: string; requirement_id: string; open?: number }) => ({ rfp_id: input.rfp_id, requirement_id: input.requirement_id, open: input.open ?? null }));

/** D-124. "Not the same": the question leaves its group for good. */
export const unlinkSameQuestionAction = serverAction("requirement_unlink_same", (input: { rfp_id: string; requirement_id: string }) => ({ rfp_id: input.rfp_id, requirement_id: input.requirement_id }));

/** D-178. The RFP's drafting notes: new drafts and revisions follow them. */
export const saveDraftingNotes = serverAction("drafting_notes_save", (rfp_id: string, fd: FormData) => ({ rfp_id, notes: String(fd.get("notes") ?? "") }));

/** D-515. The RFP's drafting speed, Standard or Full: new drafts and revisions follow it. */
export const setDraftingSpeedAction = serverAction("drafting_speed_set", (rfp_id: string, speed: string) => ({ rfp_id, speed }));

/** D-178. The consistency pass: every drafted answer read together, edits proposed. Approved answers are read, never edited. */
export const checkConsistencyAction = serverAction("drafting_check_consistency", (rfp_id: string) => ({ rfp_id }));

/** D-178. Brings the drafted answers in line with the notes, each as a change to review. Approved answers are left alone. */
export const applyDraftingNotesAction = serverAction("drafting_notes_apply", (rfp_id: string) => ({ rfp_id }));

/**
 * Accept or reject one proposed change on this RFP, from Word, the drafting notes or the consistency pass. Accepting writes the next version.
 * Each field is handed over on its own, and the page's RFP is the one decided on, whatever the request carries.
 */
export const decideRfpChange = serverAction("change_decide", (rfp_id: string, sent: DecisionInput) => ({ rfp_id, change_id: sent?.change_id, decision: sent?.decision, edited_text: sent?.edited_text, seen_version: sent?.seen_version, resolve: sent?.resolve === true || undefined }));

/** D-422: redo a rewrite whose answer changed since, on the latest words, as a new proposal the person still decides. */
export const redoRfpChange = serverAction("answer_redo", (rfp_id: string, change_id: string) => ({ rfp_id, change_id }));

/** D-250: "Accept and approve", one press for a change to an approved answer, from the changes page. */
export const acceptApproveRfpChange = serverAction("change_accept_approve", (rfp_id: string, sent: { change_id?: unknown; seen_version?: unknown }) => ({
  rfp_id,
  change_id: typeof sent?.change_id === "string" ? sent.change_id : "",
  seen_version: Number.isSafeInteger(sent?.seen_version) ? (sent.seen_version as number) : null,
}));

/** Writer view W2: a new variant of the entry, or the entry's next version (sent to its owner when the person doesn't own it). */
export const placeChangeAction = serverAction("library_place_change", (rfp_id: string, change_id: string, content_item_id: string, home: "variant" | "update") => ({ rfp_id, change_id, content_item_id, home }));

/** Writer view W2: Keep for this RFP, Add a scoped fact, or Update the fact (sent to its steward when the person doesn't keep it). */
export const placeFactAction = serverAction("fact_place_change", (rfp_id: string, change_id: string, fact_id: string, home: "keep" | "scoped" | "update") => ({ rfp_id, change_id, fact_id, home }));

/** D-333. Which boxes of a Checkbox question TSI marks, as the whole set; its Undo sends the set from before. */
export const markOptionsAction = serverAction("answer_choose_option", (rfp_id: string, requirement_id: string, options: string[]) => ({ rfp_id, requirement_id, options }));

/** D-423: a best guess for the parts of one question the library does not cover, as a proposed change a person keeps. */
export const writeBestGuessAction = serverAction("answer_best_guess", (rfp_id: string, requirement_id: string) => ({ rfp_id, requirement_id }));

/** D-451: the X marks in the buyer's spreadsheet, on the Draft row. */
export const markSheetAction = serverAction("sheet_mark", (rfp_id: string, requirement_id: string, mark: "partial" | "fully" | "no") => ({ rfp_id, requirement_id, mark }));

export const clearSheetMarkAction = serverAction("sheet_mark_clear", (rfp_id: string, requirement_id: string) => ({ rfp_id, requirement_id }));

/** D-593 PR C: Use this on Signet's suggested mark, Suggest again for one row, and Suggest marks for every row with none. */
export const takeSuggestedMarkAction = serverAction("sheet_mark_use_suggested", (rfp_id: string, requirement_id: string, hash: string) => ({ rfp_id, requirement_id, hash }));
export const suggestMarkAction = serverAction("sheet_mark_suggest", (rfp_id: string, requirement_id: string) => ({ rfp_id, requirement_id }));
export const suggestMarksAction = serverAction("sheet_marks_suggest", (rfp_id: string) => ({ rfp_id }));

export const sheetCostAction = serverAction("sheet_cost", (rfp_id: string, requirement_id: string, cost: boolean | null) => ({ rfp_id, requirement_id, cost }));

/** D-563: the row's other cells in the buyer's spreadsheet, under the answer; Take off's toast Undo puts a cell back. */
export const setFieldAction = serverAction("answer_field_set", (rfp_id: string, requirement_id: string, version: number, cell: string, value: string) => ({ rfp_id, requirement_id, version, cell, value }));

export const takeFieldOffAction = serverAction("answer_field_off", (rfp_id: string, requirement_id: string, cell: string) => ({ rfp_id, requirement_id, cell }));

export const putFieldBackAction = serverAction("answer_field_off_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-591: a writer's words in an answer's evidence panel: Take back, and Put back (each the other's Undo on the toast). */
export const setWordStandingAction = serverAction("writer_word_set_standing", (rfp_id: string, word_id: string, taken_back: boolean) => ({ rfp_id, word_id, taken_back }));
