"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { recordExpertAnswer, recordReview, resolveReviewLink } from "@/lib/review/review-links";
import { gateway } from "@/lib/ai-gateway/index";
import { checkInBackground } from "@/lib/draft/check-answer";
import { recordRouteAnswer } from "@/lib/intake/route-link";
import { replyOnLink } from "@/lib/comments/link";
import { eq } from "drizzle-orm";
import { expert_documents } from "@/lib/domain/schema";
import { finishDocument, saveDocumentAnswer } from "@/lib/review/expert-document-view";
import { linkLocked } from "@/lib/review/link-guard";
import { sendFileOnLink, sendGateFiles } from "@/lib/review/expert-file-link";
import { removeDocumentFile } from "@/lib/review/expert-document-files";
import { STATEMENT_LIMIT, type StatementChoice } from "@/lib/review/statement-words";

/** D-271: the only verdicts a link may carry; anything else is no verdict. */
const verdictOf = (v: unknown) => (v === "meets" || v === "cannot" || v === "not_ours" ? v : null);

/** D-338: only well-formed choices pass; the server checks each against the question's statements. */
function choicesOf(v: unknown): StatementChoice[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, STATEMENT_LIMIT).flatMap((c) => {
    if (!c || typeof c !== "object") return [];
    const { statement_id, text, answer, correction } = c as Record<string, unknown>;
    if (typeof statement_id !== "string" || typeof text !== "string" || (answer !== "yes" && answer !== "no" && answer !== "change")) return [];
    return [{ statement_id, text: text.slice(0, 300), answer, correction: typeof correction === "string" ? correction.slice(0, 600) : null }];
  });
}

export interface RecordReviewResult {
  ok: boolean;
  message: string;
}

/** D-341: a browser signed in as someone other than the person the link names records nothing through it. */
async function refused(token: string): Promise<RecordReviewResult | null> {
  const locked = await linkLocked(getDb(), token);
  return locked ? { ok: false, message: locked.text } : null;
}

/** The actor is the reviewer named on the request, never whoever holds the link (D-018). */
export async function recordReviewAction(
  token: string,
  input: { action: string; reason?: string; conditions?: string; edited_text?: string; requested_domain?: string },
): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  const db = getDb();
  const result = recordReview(db, { token, ...input });
  if (!result.ok) return { ok: false, message: result.message };
  // An expert's edit is a new version: its checks start at once, like any other edit.
  if (result.request.result_response_item_id) checkInBackground(db, gateway, result.request.result_response_item_id);
  revalidatePath(`/r/${token}`);
  if (result.request.rfp_id) {
    revalidatePath(`/rfps/${result.request.rfp_id}/drafting`);
    revalidatePath(`/rfps/${result.request.rfp_id}/review`);
  }
  return { ok: true, message: result.message };
}

/** The expert's answer to a drafted question, recorded as the reviewer named on the link. */
export async function recordExpertAnswerAction(token: string, answer: string, verdict?: unknown, statements?: unknown, gate_choices?: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  const result = recordExpertAnswer(getDb(), { token, answer_text: answer, verdict: verdictOf(verdict), statements: choicesOf(statements), gate_choices: gateChoicesOf(gate_choices) });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/r/${token}`);
  if (result.request.rfp_id) {
    revalidatePath(`/rfps/${result.request.rfp_id}`, "layout");
  }
  return { ok: true, message: result.message };
}

/** D-176. A routed person's answer: pursue, pass, or someone else, recorded under their name. */
export async function recordRouteAnswerAction(token: string, answer: string, note: string): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  const result = recordRouteAnswer(getDb(), { token, answer, note });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/r/${token}`);
  revalidatePath("/", "layout");
  return { ok: true, message: result.message };
}

/** D-204. The reviewer's reply on a comment, recorded under the name on the link; the link scopes which threads. */
export async function replyOnLinkAction(token: string, thread_id: unknown, body: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  if (typeof thread_id !== "string" || typeof body !== "string") return { ok: false, message: "Write the reply first." };
  const db = getDb();
  const result = replyOnLink(db, { token, thread_id, body });
  if (!result.ok) return result;
  revalidatePath(`/r/${token}`);
  const link = resolveReviewLink(db, token);
  if (link.state !== "unknown" && link.request.rfp_id) revalidatePath(`/rfps/${link.request.rfp_id}`, "layout");
  return result;
}

/** D-270. One answer on a document sent whole, saved as the person the link names; a later save replaces it until the review closes. */
/** D-402: the choices an expert named, as row ids by gate row; anything else reads as none. */
function gateChoicesOf(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const pairs = Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[0].length <= 64 && e[1].length <= 64);
  // At most 100 lists: more than any section asks; the save keeps only the lists the question has.
  return pairs.length ? Object.fromEntries(pairs.slice(0, 100)) : null;
}

export async function saveDocumentAnswerAction(token: string, expert_document_id: unknown, sme_question_id: unknown, answer: unknown, verdict?: unknown, gate_choices?: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  if (typeof expert_document_id !== "string" || typeof sme_question_id !== "string" || typeof answer !== "string") return { ok: false, message: "Write your answer first." };
  const db = getDb();
  const result = saveDocumentAnswer(db, { token, expert_document_id, sme_question_id, answer, verdict: verdictOf(verdict), gate_choices: gateChoicesOf(gate_choices) });
  if (!result.ok) return result;
  const doc = db.select({ rfp_id: expert_documents.rfp_id }).from(expert_documents).where(eq(expert_documents.expert_document_id, expert_document_id)).get();
  if (doc) revalidatePath(`/rfps/${doc.rfp_id}`, "layout");
  return result;
}

/** D-270. "I'm done, tell <sender>": recorded as the person the link names. */
export async function finishDocumentAction(token: string, expert_document_id: unknown, note: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  if (typeof expert_document_id !== "string") return { ok: false, message: "That document is not on this link." };
  const result = finishDocument(getDb(), { token, expert_document_id, note: typeof note === "string" ? note : null });
  if (!result.ok) return result;
  revalidatePath(`/r/${token}`);
  revalidatePath("/today");
  return result;
}

/** D-399. Takes one file off a section sent "only confirm", as the person the link names. */
export async function removeDocumentFileAction(token: string, expert_document_id: unknown, expert_file_read_id: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  if (typeof expert_document_id !== "string" || typeof expert_file_read_id !== "string") return { ok: false, message: "That file is not on this review. Reload the page." };
  const db = getDb();
  const result = removeDocumentFile(db, { token, expert_document_id, expert_file_read_id });
  if (!result.ok) return result;
  revalidatePath(`/r/${token}`);
  const doc = db.select({ rfp_id: expert_documents.rfp_id }).from(expert_documents).where(eq(expert_documents.expert_document_id, expert_document_id)).get();
  if (doc) revalidatePath(`/rfps/${doc.rfp_id}`, "layout");
  return result;
}

/** The file ids a reply carries, as the page posts them: strings only, at most five kept. */
const fileIds = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((x): x is string => typeof x === "string").slice(0, 6);

/** D-337. Sends the reply with its files (up to five, D-337b1): the expert's own lines and the files' lines found for each question, as the person the link names. */
export async function sendFileAction(token: string, rfp_id: unknown, expert_file_read_ids: unknown, lines: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  const ids = fileIds(expert_file_read_ids);
  if (!ids.length) return { ok: false, message: "Send the file again." };
  const typed: Record<string, string> = {};
  if (lines && typeof lines === "object") for (const [k, v] of Object.entries(lines)) if (typeof v === "string") typed[k] = v.slice(0, 20_000);
  const db = getDb();
  const r = sendFileOnLink(db, { token, rfp_id: typeof rfp_id === "string" ? rfp_id : null, expert_file_read_ids: ids, lines: typed });
  if (!r.ok) return r;
  revalidatePath(`/r/${token}`);
  revalidatePath(`/rfps/${r.rfp_id}`, "layout");
  return { ok: true, message: r.message };
}

/** D-337b1. A gate verdict sent with supporting files: the verdict is the expert's own, and the files are kept, never read. */
export async function sendGateFilesAction(token: string, expert_file_read_ids: unknown, note: unknown, verdict: unknown, gate_choices?: unknown): Promise<RecordReviewResult> {
  const no = await refused(token);
  if (no) return no;
  const ids = fileIds(expert_file_read_ids);
  if (!ids.length) return { ok: false, message: "Send the file again." };
  const db = getDb();
  const r = sendGateFiles(db, { token, verdict: verdictOf(verdict), note: typeof note === "string" ? note.slice(0, 20_000) : "", expert_file_read_ids: ids, gate_choices: gateChoicesOf(gate_choices) });
  if (!r.ok) return r;
  revalidatePath(`/r/${token}`);
  revalidatePath(`/rfps/${r.rfp_id}`, "layout");
  revalidatePath("/today");
  return { ok: true, message: r.message };
}
