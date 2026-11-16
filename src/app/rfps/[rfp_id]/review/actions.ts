"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";
import { removeWriterFile } from "@/lib/review/writer-files";
import { hiddenRfp } from "@/lib/shell/missing";
import { writer } from "@/lib/shell/me";
import type { SavedFirstView } from "@/lib/review/saved-first";

/**
 * Review's buttons, on Answers, Expert questions and Today. Each act is defined once, in
 * `lib/review/answer-actions.ts` and `lib/review/sme-actions.ts`; these keep the arguments the pages hand over and turn them into the definition's input.
 */

export interface ReviewActionResult {
  ok: boolean;
  message: string;
  /** The drafted question, so the sheet can go straight on to its link. */
  question?: { id: string; subject: string; body: string; to: string | null };
  /** A review link, shown once: the token is never stored in clear. */
  path?: string;
  expires_at?: string;
  /** D-142: who the link went to by email, when it did. */
  emailed_to?: string | null;
  /** D-430: someone saved first; the editor keeps the words and shows who, which version and its words. */
  saved_first?: SavedFirstView;
}

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "").trim();

/** The question and version that the version a button shows names, as the definitions take them. */
function versionAt(response_item_id: string) {
  const row = getDb().select({ requirement_id: response_items.requirement_id, version: response_items.version }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  return { requirement_id: row?.requirement_id ?? "", version: row?.version ?? null };
}

/** Edits never overwrite: this writes version n+1. An approved answer goes back to review. */
export const saveEdit = serverAction("answer_edit", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  ...versionAt(field(formData, "response_item_id")),
  response_text: String(formData.get("response_text") ?? ""),
}));

/** An older version's words, saved as the next version and checked like any edit. */
export const restoreAnswer = serverAction("answer_restore", (rfp_id: string, formData: FormData) => ({ rfp_id, ...versionAt(field(formData, "response_item_id")) }));

/** No draft yet: the person's own words become version 1. */
export const writeAnswer = serverAction("answer_write", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_id: field(formData, "requirement_id"),
  response_text: String(formData.get("response_text") ?? ""),
}));

/** Refused while a blocked flag stands, unless the reviewer writes down why. */
export const approveAnswer = serverAction("answer_approve", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  ...versionAt(field(formData, "response_item_id")),
  override_reason: field(formData, "override_reason") || null,
}));

/** Signet Lite B5: approve, and close the expert questions sent for it, with the person's reason. */
export const approveWithoutExpert = serverAction("answer_approve_without_expert", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  ...versionAt(field(formData, "response_item_id")),
  reason: field(formData, "reason"),
  sme_question_ids: field(formData, "sme_question_ids").split(",").filter(Boolean),
  override_reason: null,
}));

export const sendAnswerBack = serverAction("answer_send_back", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  ...versionAt(field(formData, "response_item_id")),
  reason: field(formData, "reason"),
}));

/** The one model call on this tab. It writes a body and a recipient, nothing else, and waits for a person to approve sending it. */
export const draftQuestion = serverAction("sme_question_draft", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_id: field(formData, "requirement_id"),
  open_question: field(formData, "open_question"),
  domain: field(formData, "domain") || null,
  to: null,
}));

/**
 * Approving a question makes its review link: the expert opens the question on any
 * device and answers under their own name, and the answer comes back recorded. With email on
 * (D-142) the expert gets it by email; either way the link is shown once for the approver to copy.
 */
export const approveQuestionDispatch = serverAction("sme_question_send", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  sme_question_id: field(formData, "sme_question_id"),
  sme_person_id: String(formData.get("sme_person_id") ?? "") || null,
  due: String(formData.get("due") ?? "") || null,
}));

/** Signet Lite B6: one press sends one expert every waiting question the list showed, on their one link. */
export const sendQuestionsToExpert = serverAction("sme_questions_send_to_expert", (rfp_id: string, sme_person_id: string, sme_question_ids: string[]) => ({
  rfp_id,
  sme_person_id,
  sme_question_ids,
}));

/** A person moves when a question is due, before or after the link is made. */
export const changeQuestionDue = serverAction("sme_question_due_set", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  sme_question_id: field(formData, "sme_question_id"),
  due: field(formData, "due"),
}));

/** D-210: a person rewrites a question's subject or words before the expert answers. */
export const changeQuestionWords = serverAction("sme_question_edit", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  sme_question_id: field(formData, "sme_question_id"),
  subject: String(formData.get("subject") ?? ""),
  body: String(formData.get("body") ?? ""),
}));

/** A person passes a question to someone else, before or after it is out. Defined once in `sme_question_expert_set`; Ask runs the same act on a card. */
export const changeQuestionExpert = serverAction("sme_question_expert_set", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  sme_question_id: field(formData, "sme_question_id"),
  sme_person_id: field(formData, "sme_person_id"),
}));

/** D-037: Jev reads the reply against the question and the linked draft before it is recorded. */
export const recordQuestionAnswer = serverAction("sme_answer_record", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  sme_question_id: field(formData, "sme_question_id"),
  answer_text: String(formData.get("answer_text") ?? ""),
  // D-337b2: the files a writer added that go with this answer, checked again on the server.
  ...(formData.getAll("expert_file_read_id").length ? { expert_file_read_ids: formData.getAll("expert_file_read_id").map(String) } : {}),
}));

/** D-337b2: Remove takes a writer's file out of the reading for the expert's open questions. The page's own control; no Ask way by design. */
export async function removeExpertFileAction(rfp_id: string, expert_file_read_id: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const db = getDb();
  if (hiddenRfp(db, rfp_id, gate.me.actorId)) return { ok: false, message: "That file is not one a writer added on this RFP." };
  const r = removeWriterFile(db, { rfp_id, expert_file_read_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(`/rfps/${rfp_id}`, "layout");
  return r;
}

/** D-338. With no list, Signet makes statements from the draft answer; with one, the writer's list is saved as it stands. */
export const setQuestionStatements = serverAction("sme_statements_set", (rfp_id: string, sme_question_id: string, statements: Array<{ id: string | null; text: string }> | null) => ({
  rfp_id,
  sme_question_id,
  statements,
}));
