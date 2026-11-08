import { and, asc, eq, inArray } from "drizzle-orm";
import { emit } from "@/lib/decide/context";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { buyer_questions, package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { sendBack } from "@/lib/review/states";
import { sha256Hex } from "@/lib/text/hash";
import { rowNamesOf } from "@/lib/extract/row-name-db";
import { labelFixer } from "./source-label";

export { questionsToSend } from "./buyer-questions-text";

/**
 * D-102. The buyer Q&A log: the questions TSI puts to the buyer before the questions deadline,
 * what the buyer answered, and the addenda that came in. Nothing sends. A person copies the
 * questions out, sends them the way the RFP asks (portal or email) and marks them sent; when the
 * answer comes back in an addendum or an email, a person records it. An answer about a question
 * already drafted can send that draft back for another look, as a checked addendum does (D-032).
 */

export type BuyerQuestion = typeof buyer_questions.$inferSelect;

export interface BuyerQuestionRow extends BuyerQuestion {
  /** The RFP question it is about ("3.04"), when it is about one. */
  label: string | null;
  /** D-433: the buyer's own number for that question ("3.04"), or null. The copied list the buyer receives uses this, never `label`. */
  buyer_label: string | null;
  /** The addendum the answer came in, by name. */
  source_name: string | null;
  /** The latest drafted answer to its RFP question, when there is one a buyer answer could change. */
  drafted_response_item_id: string | null;
}

export interface AddendumLogRow {
  package_item_id: string;
  name: string;
  added_at: string;
  /** Who checked it against the questions and when (D-032), or null while nobody has. */
  checked: { by: string; at: string } | null;
}

export interface BuyerQa {
  questions_deadline: string | null;
  submission_deadline: string | null;
  drafts: BuyerQuestionRow[];
  sent: BuyerQuestionRow[];
  answered: BuyerQuestionRow[];
  withdrawn: number;
  addenda: AddendumLogRow[];
}

type Result = { ok: true; message: string; id?: string } | { ok: false; message: string };

const MAX_CHARS = 4_000;
const clean = (s: string) => s.replace(/\r\n/g, "\n").trim();

function load(db: Db, rfp_id: string, id: string): BuyerQuestion | undefined {
  return db.select().from(buyer_questions).where(and(eq(buyer_questions.buyer_question_id, id), eq(buyer_questions.rfp_id, rfp_id))).get();
}

function event(db: Db, q: BuyerQuestion, type: "drafted" | "edited" | "sent" | "answered" | "withdrawn", actor_id: string, previous: string | null, correlation_id: string, metadata: Record<string, unknown> = {}) {
  emit(db, {
    rfp_id: q.rfp_id,
    correlation_id,
    event_type: `buyer_question.${type}`,
    actor_type: "user",
    actor_id,
    previous_state: previous,
    new_state: q.status,
    related_object_type: "buyer_question",
    related_object_id: q.buyer_question_id,
    metadata: { requirement_id: q.requirement_id, question: q.question_text.slice(0, 280), ...metadata },
  });
}

/** Write a question for the buyer. It stays a draft until a person sends it and says so. */
export function askBuyer(db: Db, input: { rfp_id: string; requirement_id?: string | null; text: string; actor_id: string; suggestion?: string; addendum_answer?: string }): Result {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "A question for the buyer needs a named person." };
  const text = clean(input.text);
  if (!text) return { ok: false, message: "Write the question first." };
  if (text.length > MAX_CHARS) return { ok: false, message: `Keep it under ${MAX_CHARS.toLocaleString()} characters.` };
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()) return { ok: false, message: "That RFP is gone." };
  const requirement_id = input.requirement_id?.trim() || null;
  if (requirement_id && !db.select({ id: requirements.requirement_id }).from(requirements).where(and(eq(requirements.requirement_id, requirement_id), eq(requirements.rfp_id, input.rfp_id))).get())
    return { ok: false, message: "That question is not on this RFP." };
  const row = db.insert(buyer_questions).values({ rfp_id: input.rfp_id, requirement_id, question_text: text, asked_by: actor_id }).returning().get();
  // D-120: a kept suggestion names itself, so it leaves the suggested list.
  event(db, row, "drafted", actor_id, null, `buyer-q-${row.buyer_question_id}`, { ...(input.suggestion ? { suggestion: input.suggestion } : {}), ...(input.addendum_answer ? { addendum_answer: input.addendum_answer } : {}) });
  return { ok: true, message: "Question saved to Plan & assign › Buyer Q&A, ready to send with the others.", id: row.buyer_question_id };
}

/** Change the wording while it is still a draft. Once sent, the buyer has what was sent. */
export function editBuyerQuestion(db: Db, input: { rfp_id: string; id: string; text: string; actor_id: string }): Result {
  const q = load(db, input.rfp_id, input.id);
  if (!q) return { ok: false, message: "That question is gone. Reload and try again." };
  if (q.status !== "draft") return { ok: false, message: "It was already sent, so the wording stays as sent." };
  const text = clean(input.text);
  if (!text) return { ok: false, message: "Write the question first." };
  if (text.length > MAX_CHARS) return { ok: false, message: `Keep it under ${MAX_CHARS.toLocaleString()} characters.` };
  if (text === q.question_text) return { ok: true, message: "No change." };
  const row = db.update(buyer_questions).set({ question_text: text, updated_at: new Date().toISOString() }).where(eq(buyer_questions.buyer_question_id, q.buyer_question_id)).returning().get();
  // The whole earlier wording, a hash of the new one and both times, so Undo this turn puts the row back exactly (WO-ask, slice A).
  event(db, row, "edited", input.actor_id, q.status, `buyer-q-edit-${q.buyer_question_id}-${Date.now()}`, {
    before: q.question_text.slice(0, 280),
    before_text: q.question_text,
    text_sha256: sha256Hex(text),
    updated_at_before: q.updated_at,
    updated_at: row.updated_at,
  });
  return { ok: true, message: "Question updated." };
}

/** A person sent these drafts to the buyer, outside the app. One record for the batch. */
export function markBuyerQuestionsSent(db: Db, input: { rfp_id: string; ids: string[]; actor_id: string }): Result {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "Marking questions sent needs a named person." };
  const ids = [...new Set(input.ids)];
  if (!ids.length) return { ok: false, message: "Choose the questions you sent." };
  const drafts = db
    .select()
    .from(buyer_questions)
    .where(and(eq(buyer_questions.rfp_id, input.rfp_id), inArray(buyer_questions.buyer_question_id, ids), eq(buyer_questions.status, "draft")))
    .all();
  if (!drafts.length) return { ok: false, message: "Those were already sent. Reload to see where they stand." };
  const at = new Date().toISOString();
  const correlation_id = `buyer-q-sent-${input.rfp_id}-${Date.now()}`;
  for (const q of drafts) {
    const row = db.update(buyer_questions).set({ status: "sent", sent_by: actor_id, sent_at: at, updated_at: at }).where(eq(buyer_questions.buyer_question_id, q.buyer_question_id)).returning().get();
    event(db, row, "sent", actor_id, "draft", correlation_id);
  }
  return { ok: true, message: `${count(drafts.length, "question")} marked sent. Record the answers here when they come back.` };
}

/**
 * The buyer answered. `package_item_id` is the addendum it came in, if any. With `send_back`,
 * a drafted answer to the same RFP question goes back to its drafter to be read against it.
 */
export function recordBuyerAnswer(
  db: Db,
  input: { rfp_id: string; id: string; answer: string; package_item_id?: string | null; send_back?: boolean; actor_id: string; addendum_answer?: { key: string; locator: string | null; quote: string } },
): Result {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "Recording an answer needs a named person." };
  const q = load(db, input.rfp_id, input.id);
  if (!q) return { ok: false, message: "That question is gone. Reload and try again." };
  if (q.status === "withdrawn") return { ok: false, message: "That question was dropped." };
  const answer = clean(input.answer);
  if (!answer) return { ok: false, message: "Paste or write what the buyer said." };
  if (answer.length > MAX_CHARS * 2) return { ok: false, message: `Keep it under ${(MAX_CHARS * 2).toLocaleString()} characters; the addendum itself stays on Files.` };
  const package_item_id = input.package_item_id?.trim() || null;
  const file = package_item_id
    ? db.select().from(package_items).where(and(eq(package_items.package_item_id, package_item_id), eq(package_items.rfp_id, input.rfp_id))).get()
    : null;
  if (package_item_id && !file) return { ok: false, message: "That file is not in this RFP's package." };
  const at = new Date().toISOString();
  // Answering an unsent draft means it went out some other way (a call, a pre-bid meeting): it counts as sent then.
  const row = db
    .update(buyer_questions)
    .set({ status: "answered", answer_text: answer, answer_package_item_id: file?.package_item_id ?? null, answered_by: actor_id, answered_at: at, sent_at: q.sent_at ?? at, sent_by: q.sent_by ?? actor_id, updated_at: at })
    .where(eq(buyer_questions.buyer_question_id, q.buyer_question_id))
    .returning()
    .get();
  const correlation_id = `buyer-q-answer-${q.buyer_question_id}-${Date.now()}`;
  let sent = false;
  if (input.send_back && q.requirement_id) {
    const draft = latestResponses(db, input.rfp_id).get(q.requirement_id);
    if (draft && draft.status !== "not_started" && draft.status !== "needs_source") {
      const where = file ? ` in ${file.original_filename ?? file.normalized_display_name}` : "";
      sent = sendBack(db, { response_item_id: draft.response_item_id, actor_id, reason: `The buyer answered a question about this${where}: “${answer.slice(0, 240)}${answer.length > 240 ? "…" : ""}” Read the answer against it before approving.` }).ok;
    }
  }
  event(db, row, "answered", actor_id, q.status, correlation_id, { source: file ? (file.original_filename ?? file.normalized_display_name) : null, sent_back: sent, ...(input.addendum_answer ? { addendum_answer: input.addendum_answer.key, locator: input.addendum_answer.locator, quote: input.addendum_answer.quote } : {}) });
  return { ok: true, message: sent ? "Answer recorded, and the drafted answer went back for another look." : "Answer recorded." };
}

/** Drop a question: not needed, answered elsewhere, or the deadline passed. The row stays on the record. */
export function withdrawBuyerQuestion(db: Db, input: { rfp_id: string; id: string; actor_id: string }): Result {
  const q = load(db, input.rfp_id, input.id);
  if (!q) return { ok: false, message: "That question is gone. Reload and try again." };
  if (q.status === "withdrawn") return { ok: true, message: "Already dropped." };
  if (q.status === "answered") return { ok: false, message: "The buyer already answered it." };
  const row = db.update(buyer_questions).set({ status: "withdrawn", updated_at: new Date().toISOString() }).where(eq(buyer_questions.buyer_question_id, q.buyer_question_id)).returning().get();
  event(db, row, "withdrawn", input.actor_id, q.status, `buyer-q-drop-${q.buyer_question_id}-${Date.now()}`, { updated_at_before: q.updated_at, updated_at: row.updated_at });
  return { ok: true, message: "Question dropped." };
}

function rows(db: Db, rfp_id: string, where = eq(buyer_questions.rfp_id, rfp_id)): BuyerQuestionRow[] {
  const qs = db.select().from(buyer_questions).where(where).orderBy(asc(buyer_questions.created_at)).all();
  if (!qs.length) return [];
  const reqIds = [...new Set(qs.map((q) => q.requirement_id).filter((x): x is string => !!x))];
  const reqs = rowNamesOf(db, reqIds);
  const fix = labelFixer(db, rfp_id);
  const numbers = new Map(
    (reqIds.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label }).from(requirements).where(inArray(requirements.requirement_id, reqIds)).all() : []).map((r) => [r.id, fix(r.label?.trim() || null)] as const),
  );
  const fileIds = [...new Set(qs.map((q) => q.answer_package_item_id).filter((x): x is string => !!x))];
  const files = new Map(
    (fileIds.length ? db.select().from(package_items).where(inArray(package_items.package_item_id, fileIds)).all() : []).map((f) => [f.package_item_id, f.original_filename ?? f.normalized_display_name] as const),
  );
  const latest = reqIds.length ? latestResponses(db, rfp_id) : new Map();
  return qs.map((q) => {
    const draft = q.requirement_id ? latest.get(q.requirement_id) : undefined;
    return {
      ...q,
      label: q.requirement_id ? (reqs.get(q.requirement_id) ?? null) : null,
      buyer_label: q.requirement_id ? (numbers.get(q.requirement_id) ?? null) : null,
      source_name: q.answer_package_item_id ? (files.get(q.answer_package_item_id) ?? null) : null,
      drafted_response_item_id: draft && draft.status !== "not_started" && draft.status !== "needs_source" ? draft.response_item_id : null,
    };
  });
}

/** Files that arrived after the requirements were read: the addenda, checked or not (D-032). */
export function addendaLog(db: Db, rfp_id: string): AddendumLogRow[] {
  const first = db.select({ at: requirements.created_at }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.created_at)).get();
  if (!first) return [];
  const later = db
    .select()
    .from(package_items)
    .where(eq(package_items.rfp_id, rfp_id))
    .all()
    .filter((i) => i.downloaded_or_captured_at > first.at)
    .sort((a, b) => a.downloaded_or_captured_at.localeCompare(b.downloaded_or_captured_at));
  if (!later.length) return [];
  const checks = new Map(
    db
      .select({ id: workflow_events.related_object_id, by: workflow_events.actor_id, at: workflow_events.event_at })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "package_item.addendum_checked"), inArray(workflow_events.related_object_id, later.map((i) => i.package_item_id))))
      .orderBy(workflow_events.sequence)
      .all()
      .map((e) => [e.id, { by: e.by, at: e.at }] as const),
  );
  return later.map((i) => ({ package_item_id: i.package_item_id, name: i.original_filename ?? i.normalized_display_name, added_at: i.downloaded_or_captured_at, checked: checks.get(i.package_item_id) ?? null }));
}

export function buyerQa(db: Db, rfp_id: string): BuyerQa {
  const rfp = db.select({ q: rfp_opportunities.questions_deadline, s: rfp_opportunities.submission_deadline }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const all = rows(db, rfp_id);
  return {
    questions_deadline: rfp?.q ?? null,
    submission_deadline: rfp?.s ?? null,
    drafts: all.filter((q) => q.status === "draft"),
    sent: all.filter((q) => q.status === "sent"),
    // Newest answers first: the latest word from the buyer is what a reader wants.
    answered: all.filter((q) => q.status === "answered").sort((a, b) => (b.answered_at ?? "").localeCompare(a.answered_at ?? "")),
    withdrawn: all.filter((q) => q.status === "withdrawn").length,
    addenda: addendaLog(db, rfp_id),
  };
}

/** The questions put to the buyer about one RFP question, dropped ones left out, for its line in Write. */
export function buyerQuestionsFor(db: Db, rfp_id: string, requirement_id: string): BuyerQuestionRow[] {
  return rows(db, rfp_id, and(eq(buyer_questions.rfp_id, rfp_id), eq(buyer_questions.requirement_id, requirement_id))!).filter((q) => q.status !== "withdrawn");
}

/** The same, for every RFP question at once: the Document's margin reads them all. */
export function buyerQuestionsByRequirement(db: Db, rfp_id: string): Map<string, BuyerQuestionRow[]> {
  const by = new Map<string, BuyerQuestionRow[]>();
  for (const q of rows(db, rfp_id)) {
    if (!q.requirement_id || q.status === "withdrawn") continue;
    by.set(q.requirement_id, [...(by.get(q.requirement_id) ?? []), q]);
  }
  return by;
}

/** Open counts for one RFP, for the drawer and Today. */
export function buyerQaCounts(db: Db, rfp_id: string): { drafts: number; sent: number; answered: number } {
  const all = db.select({ status: buyer_questions.status }).from(buyer_questions).where(eq(buyer_questions.rfp_id, rfp_id)).all();
  return { drafts: all.filter((q) => q.status === "draft").length, sent: all.filter((q) => q.status === "sent").length, answered: all.filter((q) => q.status === "answered").length };
}
