"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { acting, writer } from "@/lib/shell/me";
import { approveResponse, editResponse, restoreVersion, sendBack, writeResponse } from "@/lib/review/states";
import { approveDispatch, draftSmeQuestion, recordAnswer, setQuestionDue } from "@/lib/review/sme";
import { monthDay } from "@/lib/format/date";
import { createReviewRequest } from "@/lib/review/review-links";
import { emailLink, linkNote } from "@/lib/email/send";
import { readSmeReply } from "@/lib/review/sme-check";
import { sme_questions } from "@/lib/domain/schema";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { checkInBackground, isChecking } from "@/lib/draft/check-answer";
import { checkedVersions } from "@/lib/governance/run";

export interface ReviewActionResult {
  ok: boolean;
  message: string;
  /** Audit E-01: the drafted question, so the sheet can go straight on to its link. */
  question?: { id: string; subject: string; body: string; to: string | null };
  /** A review link, shown once: the token is never stored in clear. */
  path?: string;
  expires_at?: string;
  /** D-142: who the link went to by email, when it did. */
  emailed_to?: string | null;
}

// The stage bar counts expert questions and approved answers, so the whole RFP layout refreshes.
const refresh = (rfp_id: string) => revalidatePath(`/rfps/${rfp_id}`, "layout");

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "").trim();

/** Edits never overwrite: this writes version n+1. An approved answer goes back to review. */
export async function saveEdit(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const result = editResponse(db, {
    response_item_id: field(formData, "response_item_id"),
    response_text: String(formData.get("response_text") ?? ""),
    actor_id: (await acting()),
  });
  refresh(rfp_id);
  if (!result.ok) return { ok: false, message: result.error };
  // Connor, 2026-09-24: checks run by themselves after every edit, sentence by sentence.
  checkInBackground(db, gateway, result.response_item.response_item_id);
  return { ok: true, message: `Saved as version ${result.response_item.version}. Checking the new words now.` };
}

/** Backlog M7: an older version's words, saved as the next version and checked like any edit. */
export async function restoreAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const result = restoreVersion(db, { response_item_id: field(formData, "response_item_id"), actor_id: (await acting()) });
  refresh(rfp_id);
  if (!result.ok) return { ok: false, message: result.error };
  checkInBackground(db, gateway, result.response_item.response_item_id);
  const { version, change_history } = result.response_item;
  return { ok: true, message: `Version ${change_history.at(-1)?.from_version} restored as version ${version}. Checking it now.` };
}

/** No draft yet: the person's own words become version 1. */
export async function writeAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const result = writeResponse(db, {
    rfp_id,
    requirement_id: field(formData, "requirement_id"),
    response_text: String(formData.get("response_text") ?? ""),
    actor_id: (await acting()),
  });
  refresh(rfp_id);
  if (!result.ok) return { ok: false, message: result.error };
  checkInBackground(db, gateway, result.response_item.response_item_id);
  return { ok: true, message: "Saved as version 1. Checking it now." };
}

/** Refused while a blocked flag stands, unless the reviewer writes down why. */
export async function approveAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const response_item_id = field(formData, "response_item_id");
  // Connor, 2026-09-24: Approve requires the checks to have run on these exact words.
  if (!checkedVersions(db, [response_item_id]).has(response_item_id)) {
    return {
      ok: false,
      message: isChecking(db, response_item_id)
        ? "The checks are still reading this version. Approve it once they finish."
        : "The checks haven't run on this version, so it can't be approved yet. Run checks, then approve.",
    };
  }
  const result = approveResponse(db, {
    response_item_id,
    actor_id: (await acting()),
    override_reason: field(formData, "override_reason") || undefined,
  });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: `Approved version ${result.response_item.version}.` } : { ok: false, message: result.error };
}

export async function sendAnswerBack(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = sendBack(getDb(), {
    response_item_id: field(formData, "response_item_id"),
    actor_id: (await acting()),
    reason: field(formData, "reason"),
  });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: "Sent back to drafting." } : { ok: false, message: result.error };
}

/** The one model call on this tab. It writes a body and a recipient, nothing else. */
export async function draftQuestion(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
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
  return {
    ok: true,
    message: `Drafted for ${recipient.name}${recipient.department ? `, ${recipient.department}` : ""} (${routing}). Waiting for your approval.`,
    question: { id: result.question.sme_question_id, subject: result.question.subject, body: result.question.body, to: recipient.person_id ? recipient.name : null },
  };
}

/**
 * Audit E-01. Approving a question makes its review link: the expert opens the question on any
 * device and answers under their own name, and the answer comes back recorded. With email on
 * (D-142) the expert gets it by email; either way the link is shown once for the approver to copy.
 * An already approved question gets a new link.
 */
export async function approveQuestionDispatch(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const sme_question_id = field(formData, "sme_question_id");
  const existing = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get();
  if (!existing) return { ok: false, message: "No such question." };
  if (existing.status === "pending_dispatch_approval") {
    const approved = approveDispatch(db, { sme_question_id, approved_by: (await acting()), sme_person_id: String(formData.get("sme_person_id") ?? "") || null });
    if (!approved.ok) return { ok: false, message: approved.error };
  } else if (existing.status === "answered" || existing.status === "withdrawn") {
    return { ok: false, message: `This question is ${existing.status}. It needs no link.` };
  }
  const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get()!;
  if (!q.sme_person_id) return { ok: false, message: "Choose who to ask first." };
  const link = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: q.sme_person_id, requested_by: (await acting()), requested_action: q.subject, due_at: q.due_at });
  refresh(rfp_id);
  if (!link.ok) return { ok: false, message: `Approved, but the link failed: ${link.message}` };
  // D-142: with email on, the expert gets the approved question and the link by email.
  const mailed = await emailLink(db, {
    kind: "expert_question",
    person_id: q.sme_person_id,
    path: link.path,
    requested_by: link.request.requested_by,
    review_ids: [link.request.review_id],
    rfp_id: q.rfp_id,
    due_at: q.due_at,
    expires_at: link.request.expires_at,
    topic: q.subject,
    body: q.body,
  });
  return { ok: true, message: `Link made. ${linkNote(mailed, "Nothing was sent: paste it into your own email or text.")}`, path: link.path, expires_at: link.request.expires_at, emailed_to: mailed.sent ? mailed.to : null };
}

/**
 * AE-2: a person moves when a question is due, before or after the link is made. An open link
 * carries the new date; its expiry stays, so the message says when a link stops before the due day.
 */
export async function changeQuestionDue(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const result = setQuestionDue(getDb(), { sme_question_id: field(formData, "sme_question_id"), due: field(formData, "due"), actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  if (!result.changed) return { ok: true, message: "That's already the due date." };
  const due = Date.parse(result.question.due_at ?? "");
  const short = result.links.find((l) => Date.parse(l.expires_at) < due);
  const link = result.links.length ? " The link shows the new date too." : "";
  const warn = short ? ` The link stops working ${monthDay(short.expires_at)}, before it's due. Make a new link if they need the time.` : "";
  return { ok: true, message: `Due date saved.${link}${warn}` };
}

export async function recordQuestionAnswer(rfp_id: string, formData: FormData): Promise<ReviewActionResult> {
  const db = getDb();
  const sme_question_id = field(formData, "sme_question_id");
  const answer_text = String(formData.get("answer_text") ?? "");
  // D-037: Jev reads the reply against the question and the linked draft before it is recorded.
  const question = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, sme_question_id)).get();
  const reply_read = question && answer_text.trim() ? await readSmeReply(db, gateway, question, answer_text, `sme-reply-${sme_question_id}-${Date.now()}`) : null;
  const result = recordAnswer(db, { sme_question_id, answer_text, actor_id: (await acting()), reply_read });
  refresh(rfp_id);
  return result.ok ? { ok: true, message: "Answer recorded." } : { ok: false, message: result.error };
}
