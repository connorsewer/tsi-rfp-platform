"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * D-102. The buyer Q&A acts, each defined once in `lib/rfp/buyer-actions.ts` (WO-ask step 2,
 * conversion slice A); these keep the arguments the page hands over. Each records one event under
 * the person's name; nothing sends.
 */

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export const askBuyerAction = serverAction("buyer_question_add", (rfp_id: string, fd: FormData) => ({ rfp_id, requirement_id: str(fd, "requirement_id") || null, question: str(fd, "question") }));

export const editBuyerQuestionAction = serverAction("buyer_question_edit", (rfp_id: string, fd: FormData) => ({ rfp_id, buyer_question_id: str(fd, "id"), question: str(fd, "question") }));

export const markSentAction = serverAction("buyer_questions_mark_sent", (rfp_id: string, fd: FormData) => ({ rfp_id, buyer_question_ids: fd.getAll("id").map(String) }));

export const recordAnswerAction = serverAction("buyer_answer_record", (rfp_id: string, fd: FormData) => ({
  rfp_id,
  buyer_question_id: str(fd, "id"),
  answer: str(fd, "answer"),
  package_item_id: str(fd, "source") || null,
  send_back: fd.get("send_back") === "on",
}));

export const withdrawAction = serverAction("buyer_question_drop", (rfp_id: string, fd: FormData) => ({ rfp_id, buyer_question_id: str(fd, "id") }));

/** D-120: a suggested question joins the ones to send, with the person's wording if they changed it. */
export const keepSuggestionAction = serverAction("buyer_suggestion_keep", (rfp_id: string, fd: FormData) => ({ rfp_id, key: str(fd, "key"), question: str(fd, "question").trim() || null }));

export const dropSuggestionAction = serverAction("buyer_suggestion_drop", (rfp_id: string, fd: FormData) => ({ rfp_id, key: str(fd, "key") }));

/** D-120: suggest questions again, from the RFP as it reads now, charged to the person who asks. */
export const suggestAction = serverAction("buyer_questions_suggest", (rfp_id: string) => ({ rfp_id }));

/** AG-14: an answer an addendum gives goes into the log, in the person's wording if they changed it. */
export const recordAddendumAnswerAction = serverAction("addendum_answer_record", (rfp_id: string, fd: FormData) => ({
  rfp_id,
  key: str(fd, "key"),
  answer: str(fd, "answer"),
  send_back: fd.get("send_back") === "on",
}));

export const dropAddendumAnswerAction = serverAction("addendum_answer_drop", (rfp_id: string, fd: FormData) => ({ rfp_id, key: str(fd, "key") }));
