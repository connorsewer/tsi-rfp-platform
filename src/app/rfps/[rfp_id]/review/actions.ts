"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { approveResponse, editResponse, sendBack, writeResponse } from "@/lib/review/states";
import { approveDispatch, draftSmeQuestion, recordAnswer } from "@/lib/review/sme";
import { readSmeReply } from "@/lib/review/sme-check";
import { sme_questions } from "@/lib/domain/schema";
import { plainError } from "@/lib/ai-gateway/plain-error";

export interface ReviewActionResult {
  ok: boolean;
  message: string;
}

// The stage bar counts SME questions and approved answers, so the whole RFP layout refreshes.
const refresh = (rfp_id: string) => revalidatePath(`/rfps/${rfp_id}`, "layout");

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "").trim();

/** Edits never overwrite: this writes version n+1. An approved answer goes back to review. */
export async function saveEdit(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = editResponse(getDb(), {
    response_item_id: field(formData, "response_item_id"),
    response_text: String(formData.get("response_text") ?? ""),
    actor_id: DEMO_ACTOR_ID,
  });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: `Saved as version ${result.response_item.version}.` } : { ok: false, message: result.error };
}

/** No draft yet: the person's own words become version 1. */
export async function writeAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = writeResponse(getDb(), {
    rfp_id,
    requirement_id: field(formData, "requirement_id"),
    response_text: String(formData.get("response_text") ?? ""),
    actor_id: DEMO_ACTOR_ID,
  });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: "Saved as version 1." } : { ok: false, message: result.error };
}

/** Refused while a blocked flag stands, unless the reviewer writes down why. */
export async function approveAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = approveResponse(getDb(), {
    response_item_id: field(formData, "response_item_id"),
    actor_id: DEMO_ACTOR_ID,
    override_reason: field(formData, "override_reason") || undefined,
  });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: `Approved version ${result.response_item.version}.` } : { ok: false, message: result.error };
}

export async function sendAnswerBack(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = sendBack(getDb(), {
    response_item_id: field(formData, "response_item_id"),
    actor_id: DEMO_ACTOR_ID,
    reason: field(formData, "reason"),
  });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: "Sent back to drafting." } : { ok: false, message: result.error };
}

/** The one model call on this tab. It writes a body and a recipient, nothing else. */
export async function draftQuestion(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const domain = field(formData, "domain");
  const open_question = field(formData, "open_question");
  if (!domain) return { ok: false, message: "Pick the domain that owns this question." };
  if (!open_question) return { ok: false, message: "Nothing to ask." };

  let result: Awaited<ReturnType<typeof draftSmeQuestion>>;
  try {
    result = await draftSmeQuestion(getDb(), gateway, {
      response_item_id: field(formData, "response_item_id") || undefined,
      requirement_id: field(formData, "requirement_id") || undefined,
      domain,
      open_question,
      correlation_id: `review-sme-${rfp_id}-${Date.now()}`,
    });
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
  refresh(rfp_id);
  if (!result.ok) return { ok: false, message: result.error };
  const { recipient } = result;
  const routing = recipient.routing === "primary" ? "primary owner" : recipient.routing === "backup" ? "routed to the backup" : recipient.routing === "fallback" ? "no primary owner, routed to another owner" : "no owner on file";
  return { ok: true, message: `Drafted for ${recipient.name}${recipient.department ? `, ${recipient.department}` : ""} (${routing}). Waiting for your dispatch approval.` };
}

export async function approveQuestionDispatch(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = approveDispatch(getDb(), { sme_question_id: field(formData, "sme_question_id"), approved_by: DEMO_ACTOR_ID, sme_person_id: String(formData.get("sme_person_id") ?? "") || null });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: "Approved. Nothing was sent. Copy the body and send it yourself." } : { ok: false, message: result.error };
}

export async function recordQuestionAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const sme_question_id = field(formData, "sme_question_id");
  const answer_text = String(formData.get("answer_text") ?? "");
  // D-037: Jev reads the reply against the question and the linked draft before it is recorded.
  const question = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get();
  const reply_read = question && answer_text.trim() ? await readSmeReply(db, gateway, question, answer_text, `sme-reply-${sme_question_id}-${Date.now()}`) : null;
  const result = recordAnswer(db, { sme_question_id, answer_text, actor_id: DEMO_ACTOR_ID, reply_read });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: "Answer recorded." } : { ok: false, message: result.error };
}
