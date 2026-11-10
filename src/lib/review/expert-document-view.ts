import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, workflow_events as recordedEvents, expert_documents, expert_file_reads, package_items, people, required_artifacts, requirement_gates, review_requests, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { pagesWords } from "@/lib/forms/form-place";
import { recordEvent } from "@/lib/domain/events";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import { gt } from "drizzle-orm";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { headingPaths, headingWords, inDocumentOrder } from "@/lib/extract/outline";
import { labelFixer } from "@/lib/rfp/source-label";
import { actorName } from "@/lib/shell/people";
import type { DeskScope } from "./expert-desk";
import { expertLinkByToken, linkCovers, pageLapsed } from "./expert-page";
import type { ExpertDocumentRow } from "./expert-document";
import { entryRef } from "./review-links";
import { MEETS_WORDS, recordVerdict, settleRfp, type Verdict } from "./gate-verdicts";
import { wordsMissing } from "./verdict-words";
import { choiceLists, choiceProblem, keptChoices, sameChoices, type ChoiceList } from "./gate-choice-ask";
import { recordAnswer } from "./sme";
import { rowsAsWords } from "@/lib/text/rich";

/**
 * D-270. What the expert's link shows for a document sent whole, and the acts on it: an answer saved
 * as they go, "I'm done, tell <sender>", and the sender's Close review. Each item is still its own
 * expert question with its own review request (D-212), so an answer lands where any expert answer
 * does: on the question, read by the drafter and shown on the gate under "Asked".
 */

export interface DocItem {
  sme_question_id: string;
  review_id: string;
  /** The item's own address under the person's link. */
  entry: string;
  /** D-412: "form" is the one item of a form sent to fill in: done when a copy is sent back, or the expert says it is not theirs. */
  kind: "gate" | "question" | "form";
  answer: string | null;
  answered_at: string | null;
  /** D-271: on a gate, the expert's own "We meet this" or "We cannot meet this as written"; a gate item is done only with one. */
  verdict: Verdict | null;
  /** Withdrawn when the review was closed, or passed to someone else. */
  open: boolean;
  /** D-402: on a gate item, each one-choice gate it asks about, with its choices; empty for any other. */
  choices: ChoiceList[];
  /** D-402: the choice the expert named for each list, with their "We meet this". */
  gate_choices: Record<string, string> | null;
}

export type DocRow =
  | { type: "section"; id: string; label: string | null; text: string; level: number }
  | { type: "context"; id: string; label: string | null; text: string }
  | { type: "item"; id: string; label: string | null; text: string; item: DocItem };

export interface DocSection {
  id: string;
  title: string | null;
  rows: DocRow[];
  open: number;
  items: number;
}

export interface DocPage {
  document: ExpertDocumentRow;
  rfp_name: string;
  person_name: string;
  sender: { name: string; email: string | null };
  due_at: string | null;
  sections: DocSection[];
  answered: number;
  total: number;
  /** The first item still waiting, to jump to. */
  next: { id: string; label: string | null } | null;
  closed: boolean;
  file: boolean;
  /** A person asked only to confirm answers this one item for the whole range; every row is context. */
  confirm: DocItem | null;
  /** D-399: the files kept with the confirm item; names are as the sender gave them. */
  files: Array<{ id: string; name: string }>;
  /** D-412: a form to fill in: its pages, as the sender linked them, and the file they are in. */
  form: { pages: string; file: string } | null;
}

/** The documents sent to the person on the link's RFP, newest first. */
export function deskDocuments(db: Db, desk: DeskScope): ExpertDocumentRow[] {
  return db
    .select()
    .from(expert_documents)
    .where(and(eq(expert_documents.rfp_id, desk.rfp_id), eq(expert_documents.person_id, desk.person_id)))
    .all()
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** The sender's name and the address the expert can reach them at, from People. */
export function senderOf(db: Db, actor_id: string): { name: string; email: string | null } {
  const p = db.select({ name: people.name, email: people.email }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, actor_id)).get();
  return p ?? { name: actorName(actor_id), email: null };
}

export const ANSWERABLE = new Set(["awaiting_response", "overdue", "answered", "approved_for_dispatch"]);

/** D-271: a question is done when answered; a gate only when the expert said whether TSI meets it. */
export const itemDone = (item: { kind: DocItem["kind"]; answer: string | null; verdict: Verdict | null }) => (item.kind === "gate" ? !!item.verdict : item.kind === "form" ? !!item.verdict || !!item.answer?.trim() : !!item.answer?.trim());

/** The questions among these that ask about a gate: on a gate's row, or the one item of an "only confirm" send. */
function gateQuestions(db: Db, qs: Array<typeof sme_questions.$inferSelect>, docs: ExpertDocumentRow[]): Set<string> {
  const confirming = new Set(docs.filter((d) => d.ask_kind === "confirm_only").map((d) => d.expert_document_id));
  const rows = qs.map((q) => q.requirement_id).filter((x): x is string => !!x);
  const gated = new Set(
    rows.length
      ? db
          .select({ id: requirement_gates.requirement_id, d: requirement_gates.final_disposition })
          .from(requirement_gates)
          .where(inArray(requirement_gates.requirement_id, rows))
          .all()
          .filter((g) => g.d !== "not_a_gate")
          .map((g) => g.id)
      : [],
  );
  return new Set(qs.filter((q) => (q.expert_document_id && confirming.has(q.expert_document_id)) || (q.requirement_id && gated.has(q.requirement_id))).map((q) => q.sme_question_id));
}

/** The key of a confirm-only item on a whole file, which sits on no row. */
const WHOLE = "whole";

/** The items of a document on the person's link, by requirement. */
function itemsOf(db: Db, doc: ExpertDocumentRow, token: string): Map<string, DocItem> {
  const qs = db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, doc.expert_document_id)).all();
  if (!qs.length) return new Map();
  const reviews = new Map(
    db
      .select()
      .from(review_requests)
      .where(and(eq(review_requests.target_type, "sme_question"), eq(review_requests.reviewer_person_id, doc.person_id), inArray(review_requests.target_id, qs.map((q) => q.sme_question_id))))
      .all()
      .map((r) => [r.target_id, r] as const),
  );
  const gates = gateQuestions(db, qs, [doc]);
  const out = new Map<string, DocItem>();
  for (const q of qs) {
    const r = reviews.get(q.sme_question_id);
    // A question passed to someone else leaves this person's document.
    if (!r || q.sme_person_id !== doc.person_id) continue;
    if (!q.requirement_id && doc.ask_kind === "answer_and_confirm") continue;
    out.set(q.requirement_id ?? WHOLE, {
      sme_question_id: q.sme_question_id,
      review_id: r.review_id,
      entry: entryRef(token, r.review_id),
      kind: doc.ask_kind === "complete_form" ? "form" : gates.has(q.sme_question_id) ? "gate" : "question",
      answer: q.answer_text,
      answered_at: q.answered_at,
      verdict: q.verdict ?? null,
      open: ANSWERABLE.has(q.status) && r.status !== "revoked" && !doc.closed_at,
      choices: gates.has(q.sme_question_id) ? choiceLists(db, q) : [],
      gate_choices: q.gate_choices ?? null,
    });
  }
  return out;
}

/** The page for one document: its rows in the document's order, folded by its top headings. */
export function documentPage(db: Db, desk: DeskScope, token: string, expert_document_id: string): DocPage | null {
  const doc = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, expert_document_id)).get();
  if (!doc || doc.rfp_id !== desk.rfp_id || doc.person_id !== desk.person_id) return null;
  const found = itemsOf(db, doc, token);
  // Confirm only: the one item stands above the range, and its rows are there to read.
  // D-412: a form to fill in is one item the same way, with the section's rows to read beside it.
  const confirm = doc.ask_kind !== "answer_and_confirm" ? ([...found.values()][0] ?? null) : null;
  const items = confirm ? new Map<string, DocItem>() : found;
  const all = inDocumentOrder(db, doc.rfp_id);
  const fix = labelFixer(db, doc.rfp_id);
  let rows: typeof all;
  if (doc.mode === "whole_file") rows = all.filter((r) => items.has(r.requirement_id));
  else if (doc.heading_requirement_id) {
    const paths = headingPaths(all);
    rows = all.filter((r) => r.requirement_id === doc.heading_requirement_id || (paths.get(r.requirement_id) ?? []).some((h) => h.requirement_id === doc.heading_requirement_id));
  } else {
    const files = fileOfRows(db, doc.rfp_id, all);
    rows = all.filter((r) => files.get(r.requirement_id) === doc.package_item_id || items.has(r.requirement_id));
  }
  // D-399: a confirm-only send that froze its gate rows shows those rows and no others as gates, so the page
  // says what the one answer counts on: a gate added under the heading later is left off (it stays open and
  // is asked on its own), and a frozen row moved out of the range (D-383) still shows here.
  if (confirm && doc.covered_requirement_ids && doc.mode !== "whole_file") {
    const covered = new Set(doc.covered_requirement_ids);
    const gated = new Set(
      db
        .select({ id: requirement_gates.requirement_id, d: requirement_gates.final_disposition })
        .from(requirement_gates)
        .where(eq(requirement_gates.rfp_id, doc.rfp_id))
        .all()
        .filter((g) => g.d !== "not_a_gate")
        .map((g) => g.id),
    );
    const kept = new Set(rows.filter((r) => covered.has(r.requirement_id) || !gated.has(r.requirement_id)).map((r) => r.requirement_id));
    for (const id of covered) kept.add(id);
    rows = all.filter((r) => kept.has(r.requirement_id));
  }
  // The outermost heading in the range folds its rows; rows before any heading sit in an untitled section.
  const top = Math.min(...rows.filter((r) => r.kind === "heading").map((r) => r.heading_level ?? 1), 9);
  const sections: DocSection[] = [];
  let cur: DocSection | null = null;
  for (const r of rows) {
    const label = fix(r.source_label);
    if (r.kind === "heading" && (r.heading_level ?? 1) <= top) {
      cur = { id: r.requirement_id, title: headingWords(r, (x) => fix(x.source_label)), rows: [], open: 0, items: 0 };
      sections.push(cur);
      continue;
    }
    if (!cur) {
      cur = { id: "start", title: null, rows: [], open: 0, items: 0 };
      sections.push(cur);
    }
    const item = items.get(r.requirement_id);
    if (item) {
      cur.rows.push({ type: "item", id: r.requirement_id, label, text: rowsAsWords(r.requirement_text), item });
      cur.items += 1;
      if (item.open && !itemDone(item)) cur.open += 1;
    } else if (r.kind === "heading") cur.rows.push({ type: "section", id: r.requirement_id, label, text: r.requirement_text, level: r.heading_level ?? 1 });
    else cur.rows.push({ type: "context", id: r.requirement_id, label, text: r.requirement_text });
  }
  const flat = confirm
    ? [{ type: "item" as const, id: confirm.sme_question_id, label: null, text: doc.title, item: confirm }]
    : sections.flatMap((s) => s.rows).filter((x): x is Extract<DocRow, { type: "item" }> => x.type === "item");
  const waiting = flat.find((x) => x.item.open && !itemDone(x.item));
  const rfp = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, doc.rfp_id)).get();
  const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, doc.person_id)).get();
  const due = db.select({ due: sme_questions.due_at }).from(sme_questions).where(eq(sme_questions.expert_document_id, doc.expert_document_id)).all().map((q) => q.due).filter((d): d is string => !!d).sort()[0] ?? null;
  return {
    document: doc,
    rfp_name: rfp?.name ?? "this RFP",
    person_name: person?.name ?? "you",
    sender: senderOf(db, doc.created_by),
    due_at: due,
    sections: sections.filter((s) => s.rows.length > 0),
    answered: flat.filter((x) => itemDone(x.item)).length,
    total: flat.length,
    next: waiting ? { id: waiting.id, label: waiting.label } : null,
    closed: !!doc.closed_at,
    file: !!doc.package_item_id,
    confirm,
    form: doc.ask_kind === "complete_form" ? formOfSend(db, doc) : null,
    files: confirm ? documentFiles(db, { rfp_id: doc.rfp_id, person_id: doc.person_id, sme_question_id: confirm.sme_question_id }).map((f) => ({ id: f.expert_file_read_id, name: f.file_name })) : [],
  };
}

/** D-412: the pages of the form a send is for, as stored when the sender linked it. */
function formOfSend(db: Db, doc: ExpertDocumentRow): DocPage["form"] {
  const form = doc.required_artifact_id ? db.select({ place: required_artifacts.form_place }).from(required_artifacts).where(eq(required_artifacts.required_artifact_id, doc.required_artifact_id)).get() : undefined;
  if (!form?.place) return null;
  const file = doc.package_item_id ? db.select({ name: package_items.normalized_display_name }).from(package_items).where(eq(package_items.package_item_id, doc.package_item_id)).get()?.name : null;
  return { pages: pagesWords(form.place), file: (file ?? "the RFP").replace(/\.pdf$/i, "") };
}

/** D-399: the files kept with an "only confirm" send's one question, oldest first. */
export function documentFiles(db: Db, scope: { rfp_id: string; person_id: string; sme_question_id: string }): Array<typeof expert_file_reads.$inferSelect> {
  return db
    .select()
    .from(expert_file_reads)
    .where(and(eq(expert_file_reads.rfp_id, scope.rfp_id), eq(expert_file_reads.sme_person_id, scope.person_id), eq(expert_file_reads.status, "kept")))
    .all()
    .filter((f) => f.uploaded_via === "expert_link" && !!f.sent_at && (f.results ?? []).some((r) => r.sme_question_id === scope.sme_question_id))
    .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at));
}

export type DocActResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * The document a link opens: either the person's link for its RFP (D-212) or their link across RFPs
 * (D-273), while it works. Null when the link doesn't reach it.
 */
export function documentByLink(db: Db, token: string, expert_document_id: string, now: Date = new Date()): { desk: DeskScope; doc: ExpertDocumentRow } | { message: string } {
  const link = expertLinkByToken(db, token);
  if (!link) return { message: "This link does not open anything. Ask the person who sent it." };
  if (link.status === "revoked") return { message: "This link was replaced. Ask the person who sent it for the new one." };
  if (pageLapsed(link, now)) return { message: "This link has expired. Ask the person who sent it for a new one." };
  const doc = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, expert_document_id)).get();
  if (!doc || !linkCovers(link, doc)) return { message: "That document is not on this link." };
  return { desk: { rfp_id: doc.rfp_id, person_id: doc.person_id }, doc };
}

/** Resolves the person's link for an act on a document, refusing a link that no longer opens. */
function deskFor(db: Db, token: string, expert_document_id: string, now: Date): { desk: DeskScope; doc: ExpertDocumentRow } | { message: string } {
  const found = documentByLink(db, token, expert_document_id, now);
  if ("message" in found) return found;
  const { doc } = found;
  if (doc.closed_at) return { message: `${actorName(doc.closed_by)} closed this review, so answers cannot change. Ask them if something needs to.` };
  return found;
}

/**
 * Saves one answer, as the person the link names. A later save replaces the words: the expert can
 * change an answer until the review is closed. The item's review request completes on its first answer.
 * D-271: on a gate, `verdict` is the expert's own "meets" or "cannot" (which needs a line on why); the
 * gate's state is read again from every expert asked, and settles when they all agree TSI meets it.
 */
export function saveDocumentAnswer(db: Db, input: { token: string; expert_document_id: string; sme_question_id: string; answer: string; verdict?: Verdict | null; gate_choices?: Record<string, string> | null; now?: Date }): DocActResult {
  const now = input.now ?? new Date();
  const found = deskFor(db, input.token, input.expert_document_id, now);
  if ("message" in found) return { ok: false, message: found.message };
  const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.sme_question_id)).get();
  if (!q || q.expert_document_id !== found.doc.expert_document_id || q.sme_person_id !== found.desk.person_id) return { ok: false, message: "That item is not on this document." };
  if (!ANSWERABLE.has(q.status)) return { ok: false, message: "That one was taken off your list." };
  const verdict = input.verdict ?? null;
  // D-412: on a form to fill in, the expert can say it is not theirs (and who should), never that TSI meets it.
  const formItem = found.doc.ask_kind === "complete_form";
  if (verdict && formItem && verdict !== "not_ours") return { ok: false, message: "Upload the completed copy, or say who should fill it in." };
  if (verdict && !formItem && !gateQuestions(db, [q], [found.doc]).has(q.sme_question_id)) return { ok: false, message: "This one asks for an answer, not whether TSI meets it." };
  const missing = wordsMissing(verdict, input.answer);
  if (missing) return { ok: false, message: missing };
  // D-402: a "We meet this" on a one-choice gate names the choice that is true for TSI.
  const lists = verdict ? choiceLists(db, q) : [];
  const unchosen = choiceProblem(lists, verdict, input.gate_choices);
  if (unchosen) return { ok: false, message: unchosen };
  const gate_choices = keptChoices(lists, verdict, input.gate_choices);
  const text = input.answer.trim() || (verdict === "meets" ? MEETS_WORDS : "");
  if (!text) return { ok: false, message: "Write your answer first." };
  const review = db
    .select()
    .from(review_requests)
    .where(and(eq(review_requests.target_type, "sme_question"), eq(review_requests.target_id, q.sme_question_id), eq(review_requests.reviewer_person_id, found.desk.person_id), inArray(review_requests.status, ["open", "completed"])))
    .get();
  if (!review) return { ok: false, message: "That one was taken off your list." };
  const sameVerdict = !input.verdict || (q.verdict === verdict && sameChoices(q.gate_choices, gate_choices));
  if ((q.answer_text ?? "").trim() === text && sameVerdict) return { ok: true, message: "Saved." };
  return db.transaction(() => {
    if ((q.answer_text ?? "").trim() !== text) {
      const answered = recordAnswer(db, { sme_question_id: q.sme_question_id, answer_text: text, actor_id: found.desk.person_id });
      if (!answered.ok) return { ok: false as const, message: answered.error };
    }
    if (!sameVerdict && verdict) recordVerdict(db, { question: q, verdict, person_id: found.desk.person_id, now, expert_document_id: found.doc.expert_document_id, gate_choices });
    if (review.status === "open") {
      const done = db.update(review_requests).set({ status: "completed", completed_at: now.toISOString(), edited_text: text }).where(eq(review_requests.review_id, review.review_id)).returning().get();
      recordEvent(db, {
        correlation_id: done.review_id,
        rfp_id: done.rfp_id,
        event_type: "review_request.recorded",
        actor_type: "user",
        actor_id: found.desk.person_id,
        previous_state: "open",
        new_state: "completed",
        reason: null,
        related_object_type: "sme_question",
        related_object_id: q.sme_question_id,
        metadata: { review_id: done.review_id, via: "review_link", answered_question: true, characters: text.length, expert_document_id: found.doc.expert_document_id },
      });
    } else db.update(review_requests).set({ edited_text: text }).where(eq(review_requests.review_id, review.review_id)).run();
    return { ok: true as const, message: "Saved." };
  });
}

/** "I'm done, tell <sender>": the sender's Today gets it, with what is still open. Answers can still change. */
export function finishDocument(db: Db, input: { token: string; expert_document_id: string; note?: string | null; now?: Date }): DocActResult {
  const now = input.now ?? new Date();
  const found = deskFor(db, input.token, input.expert_document_id, now);
  if ("message" in found) return { ok: false, message: found.message };
  const note = input.note?.trim().slice(0, 2000) || null;
  const qs = db.select().from(sme_questions).where(and(eq(sme_questions.expert_document_id, found.doc.expert_document_id), eq(sme_questions.sme_person_id, found.desk.person_id))).all();
  const gated = gateQuestions(db, qs, [found.doc]);
  const open = qs.filter((q) => ANSWERABLE.has(q.status) && !itemDone({ kind: gated.has(q.sme_question_id) ? "gate" : "question", answer: q.answer_text, verdict: q.verdict ?? null })).length;
  db.transaction(() => {
    db.update(expert_documents).set({ finished_at: now.toISOString(), finished_note: note }).where(eq(expert_documents.expert_document_id, found.doc.expert_document_id)).run();
    recordEvent(db, {
      correlation_id: found.doc.expert_document_id,
      rfp_id: found.doc.rfp_id,
      event_type: "expert_document.finished",
      actor_type: "user",
      actor_id: found.desk.person_id,
      previous_state: found.doc.finished_at ? "finished" : "sent",
      new_state: "finished",
      reason: note,
      related_object_type: "expert_document",
      related_object_id: found.doc.expert_document_id,
      metadata: { via: "review_link", answered: qs.length - open, open, title: found.doc.title },
    });
  });
  const sender = senderOf(db, found.doc.created_by).name.split(" ")[0];
  return { ok: true, message: `Thanks. ${sender} has been told.` };
}

/**
 * The sender closes the review: the expert's page turns read only, and items still unanswered come
 * off the link (their questions are withdrawn, the rows keep their owner). Answers already given stay.
 */
export function closeDocument(db: Db, input: { rfp_id: string; expert_document_id: string; actor_id: string; now?: Date }): DocActResult & { withdrawn?: number } {
  if (!input.actor_id) return { ok: false, message: "Closing a review needs a named person." };
  const now = (input.now ?? new Date()).toISOString();
  const doc = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, input.expert_document_id)).get();
  if (!doc || doc.rfp_id !== input.rfp_id) return { ok: false, message: "That review is not on this RFP." };
  if (doc.closed_at) return { ok: false, message: "That review is already closed." };
  const open = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.expert_document_id, doc.expert_document_id), eq(sme_questions.sme_person_id, doc.person_id)))
    .all()
    .filter((q) => ANSWERABLE.has(q.status) && q.status !== "answered");
  db.transaction(() => {
    db.update(expert_documents).set({ closed_at: now, closed_by: input.actor_id }).where(eq(expert_documents.expert_document_id, doc.expert_document_id)).run();
    if (open.length) {
      const ids = open.map((q) => q.sme_question_id);
      db.update(sme_questions).set({ status: "withdrawn" }).where(inArray(sme_questions.sme_question_id, ids)).run();
      db.update(review_requests)
        .set({ status: "revoked", revoked_by: input.actor_id, revoked_at: now })
        .where(and(eq(review_requests.target_type, "sme_question"), inArray(review_requests.target_id, ids), eq(review_requests.status, "open")))
        .run();
    }
    recordEvent(db, {
      correlation_id: doc.expert_document_id,
      rfp_id: doc.rfp_id,
      event_type: "expert_document.closed",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: doc.finished_at ? "finished" : "sent",
      new_state: "closed",
      reason: null,
      related_object_type: "expert_document",
      related_object_id: doc.expert_document_id,
      metadata: { person_id: doc.person_id, title: doc.title, withdrawn: open.length, withdrawn_ids: open.map((q) => q.sme_question_id), withdrawn_from: Object.fromEntries(open.map((q) => [q.sme_question_id, q.status])) },
    });
  });
  // D-271: the items it took off no longer hold a gate back, so every expert still asked may pass it.
  settleRfp(db, doc.rfp_id, input.actor_id);
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, doc.person_id)).get()?.name ?? "the expert";
  return { ok: true, message: `Closed. ${name}'s page is read only now${open.length ? `, and ${open.length} unanswered ${open.length === 1 ? "item came" : "items came"} off their link` : ""}.`, withdrawn: open.length };
}

/** What Requirements and Today say about each document sent on an RFP. */
export interface DocumentStatus {
  document: ExpertDocumentRow;
  person_name: string;
  answered: number;
  open: number;
  total: number;
  /** D-271: of their gates, how many they say TSI can't meet as written. */
  cannot: number;
  due_at: string | null;
}

export function documentStatuses(db: Db, rfp_id: string): DocumentStatus[] {
  const docs = db.select().from(expert_documents).where(eq(expert_documents.rfp_id, rfp_id)).all();
  if (!docs.length) return [];
  const qs = db.select().from(sme_questions).where(inArray(sme_questions.expert_document_id, docs.map((d) => d.expert_document_id))).all();
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const gated = gateQuestions(db, qs, docs);
  return docs
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((d) => {
      const mine = qs.filter((q) => q.expert_document_id === d.expert_document_id && q.sme_person_id === d.person_id && q.status !== "withdrawn");
      const answered = mine.filter((q) => itemDone({ kind: gated.has(q.sme_question_id) ? "gate" : "question", answer: q.answer_text, verdict: q.verdict ?? null })).length;
      const cannot = mine.filter((q) => gated.has(q.sme_question_id) && q.verdict === "cannot").length;
      return { document: d, person_name: names.get(d.person_id) ?? "the expert", answered, open: mine.length - answered, total: mine.length, cannot, due_at: mine.map((q) => q.due_at).filter((x): x is string => !!x).sort()[0] ?? null };
    });
}


/**
 * Undo this turn reopens a review Close review closed, while it is still closed and nothing happened
 * on it since: the page takes answers again, and the items the close took off the link come back on it.
 */
const reopenDocument: Reverser = (db, e, by) => {
  const doc = e.related_object_id ? db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, e.related_object_id)).get() : undefined;
  if (!doc) return { ok: false, why: "That review is gone, so there is nothing to reopen." };
  if (!doc.closed_at) return { ok: false, why: "That review is open already." };
  const since = db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(eq(sme_questions.expert_document_id, doc.expert_document_id)).all().map((q) => q.id);
  const later = db
    .select({ id: recordedEvents.event_id })
    .from(recordedEvents)
    .where(and(gt(recordedEvents.sequence, e.sequence), inArray(recordedEvents.related_object_id, [doc.expert_document_id, ...since])))
    .get();
  if (later) return { ok: false, why: "Something changed on it since, so it stays closed." };
  const ids = ((e.metadata ?? {}) as { withdrawn_ids?: unknown }).withdrawn_ids;
  const back = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  db.update(expert_documents).set({ closed_at: null, closed_by: null }).where(eq(expert_documents.expert_document_id, doc.expert_document_id)).run();
  if (back.length) {
    // Each item goes back to the state it was in (waiting, or overdue), as the close recorded it.
    const from = ((e.metadata ?? {}) as { withdrawn_from?: Record<string, string> }).withdrawn_from ?? {};
    for (const id of back) {
      const status = (from[id] ?? "awaiting_response") as typeof sme_questions.$inferSelect.status;
      db.update(sme_questions).set({ status }).where(and(eq(sme_questions.sme_question_id, id), eq(sme_questions.status, "withdrawn"))).run();
    }
    db.update(review_requests)
      .set({ status: "open", revoked_by: null, revoked_at: null })
      .where(and(eq(review_requests.target_type, "sme_question"), inArray(review_requests.target_id, back), eq(review_requests.status, "revoked"), eq(review_requests.revoked_at, doc.closed_at)))
      .run();
  }
  appendEvent(db, by.principal, {
    rfp_id: doc.rfp_id,
    event_type: "expert_document.closed",
    previous_state: "closed",
    new_state: doc.finished_at ? "finished" : "sent",
    reason: UNDID,
    related_object_type: "expert_document",
    related_object_id: doc.expert_document_id,
    metadata: { person_id: doc.person_id, title: doc.title, restored: back.length, ...reverses(e, by) },
  });
  settleRfp(db, doc.rfp_id, by.principal.actor_id);
  return { ok: true };
};

export const EXPERT_DOCUMENT_REVERSERS = { "expert_document.closed": reopenDocument };
