"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { closedRefusal, refusal } from "@/lib/actions/refusals";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { response_items, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { setQuestionExpert } from "@/lib/review/sme";
import { isClosed } from "@/lib/rfp/lifecycle";
import { hiddenRfp } from "@/lib/shell/missing";
import { writer } from "@/lib/shell/me";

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

/**
 * A person passes a question to someone else, before or after its link is made. An open link was made for the earlier
 * expert, so it stops and the question needs a new one. It runs the same checks an act's definition does (a closed RFP,
 * someone else's practice RFP), but it is no act of Ask's: who is asked is the approver's call, and Ask names an expert only with @
 * when it drafts (`ASK_EXCLUDED`).
 */
export async function changeQuestionExpert(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const db = getDb();
  const sme_question_id = field(formData, "sme_question_id");
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || hiddenRfp(db, rfp_id, gate.me.actorId)) return { ok: false, message: refusal("act_rfp_missing").message };
  if (isClosed(rfp.s)) return { ok: false, message: closedRefusal(rfp.s).message };
  if (!db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(and(eq(sme_questions.sme_question_id, sme_question_id), eq(sme_questions.rfp_id, rfp_id))).get()) {
    return { ok: false, message: "That expert question isn't on this RFP." };
  }
  const result = setQuestionExpert(db, { sme_question_id, sme_person_id: field(formData, "sme_person_id"), actor_id: gate.me.actorId });
  if (!result.ok) return { ok: false, message: result.error };
  if (!result.changed) return { ok: true, message: "They're already the one asked." };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  revalidatePath("/today");
  return { ok: true, message: result.links_stopped ? "Passed on. The earlier link stopped working, so make a new one for them." : "Passed on." };
}

/** D-037: Jev reads the reply against the question and the linked draft before it is recorded. */
export const recordQuestionAnswer = serverAction("sme_answer_record", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  sme_question_id: field(formData, "sme_question_id"),
  answer_text: String(formData.get("answer_text") ?? ""),
}));
