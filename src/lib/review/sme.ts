import type { SME_QUESTION_STATUS, WorkflowEventType } from "@/lib/domain/enums";
import { settleRfp } from "./gate-verdicts";
import type { EventActor } from "./states";
import { and, eq, gt, isNotNull, isNull, lt, notInArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { smeQuestionDrafterTask } from "@/lib/ai-gateway/tasks/sme-question-drafter";
import { domain_owners, people, requirements, response_items, review_requests, sme_questions, workflow_events } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { coverFor, notAskable, rfpLob, shortDay } from "@/lib/people/directory";
import type { SmeReplyRead } from "./sme-check";
import { plainText } from "@/lib/text/rich";
import { dayInZone, endOfDayOrNull, instantMs, teamZone } from "@/lib/time/zone";
import { dueAtFor, dueRefusal, usualDueAt } from "./due-choice";
import { recordEvent } from "@/lib/domain/events";
import { label } from "@/lib/rfp/labels";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { chosenExperts, type ChosenExpert } from "@/lib/write/experts";
import { questionDomains } from "@/lib/write/owners";

/**
 * WO-review item 3. AI-TASK-011 writes a body; a person approves the dispatch;
 * the UI hands over a recipient and a "Copy email" button. Nothing in this file
 * opens a socket (AGENTS.md rule 8). Silence is never approval (BR-015): an
 * unanswered question goes `overdue` and stays open.
 */

export type SmeQuestionRow = typeof sme_questions.$inferSelect;

export interface SmeRecipient {
  person_id: string | null;
  name: string;
  department: string | null;
  responsibility: string | null;
  /**
   * How the row was found: the domain's primary owner, the backup (the owner is away, or the
   * area has only a backup on file), any other owner, or nobody (D-022). Or the person who asked
   * named them, by @-mentioning them in Ask. Or a person chose them as the row's expert (D-509, D-537).
   */
  routing: OwnerRouting | "mentioned" | "chosen";
}

/** How the subject area's routing found someone (D-022). */
export type OwnerRouting = "primary" | "backup" | "fallback" | "unassigned";

export type SmeResult = { ok: true; question: SmeQuestionRow; recipient: SmeRecipient } | { ok: false; error: string };
export type SmeUpdate = { ok: true; question: SmeQuestionRow } | { ok: false; error: string };

const UNASSIGNED: SmeRecipient & { routing: OwnerRouting } = { person_id: null, name: "Unassigned", department: null, responsibility: null, routing: "unassigned" };

/**
 * The domain's primary owner, or their backup while they're away (D-022); else any current
 * owner; else nobody. `lob` prefers owners named for the RFP's line of business.
 */
export function routeToOwner(db: Db, domain: string, opts: { lob?: string | null; now?: Date } = {}): SmeRecipient & { routing: OwnerRouting } {
  const cover = coverFor(db, domain, opts);
  let person_id = cover.ask?.person_id ?? null;
  let routing: OwnerRouting = cover.why === "owner" ? "primary" : "backup";
  if (!person_id) {
    const other = db
      .select()
      .from(domain_owners)
      .where(and(eq(domain_owners.domain, domain), isNull(domain_owners.effective_to)))
      .all()[0];
    if (!other) return UNASSIGNED;
    person_id = other.person_id;
    routing = "fallback";
  }
  const person = db.select().from(people).where(eq(people.person_id, person_id)).get();
  if (!person) return UNASSIGNED;
  return { person_id: person.person_id, name: person.name, department: person.department, responsibility: person.rfp_responsibility, routing };
}

/**
 * D-537. Who a question about this row goes to when nobody named someone for it on this ask: the row's
 * expert as a person chose it (D-509), else the subject area's routing. A chosen person is asked even while
 * away, since a person chose them; Answers shows they are away. A chosen department, "No expert" or a chosen
 * person no longer on People names no person, so a person picks who to ask on Review. Signet's suggestion
 * never stands in for a choice.
 */
export function recipientFor(db: Db, row: ExpertRow, domain: string): SmeRecipient {
  return chosenRecipient(db, chosenExperts(db, row.rfp_id)(row)) ?? routeToOwner(db, domain, { lob: rfpLob(db, row.rfp_id) });
}

type ExpertRow = Pick<typeof requirements.$inferSelect, "rfp_id" | "category" | "requirement_text" | "expert_person_id" | "expert_department_id" | "expert_set_by">;

/** The recipient a person's choice makes, or undefined while nobody chose. */
function chosenRecipient(db: Db, chosen: ChosenExpert | null): SmeRecipient | undefined {
  if (!chosen) return undefined;
  if (chosen.kind === "department") return { person_id: null, name: `${chosen.name} department`, department: chosen.name, responsibility: null, routing: "chosen" };
  const person = chosen.kind === "person" && chosen.contact ? db.select().from(people).where(eq(people.person_id, chosen.id)).get() : undefined;
  if (!person) return UNASSIGNED;
  return { person_id: person.person_id, name: person.name, department: person.department, responsibility: person.rfp_responsibility, routing: "chosen" };
}

/** The subject area a question about a row files under when the person names none: the row's own (D-537). */
export function rowArea(row: Pick<typeof requirements.$inferSelect, "category" | "requirement_text">): string | null {
  return questionDomains(row)[0] ?? null;
}

/**
 * Each row whose expert a person chose: who a question goes to (null when the choice names no person), and the
 * area it files under when the sheet names none (null when the row maps to no area, so the sheet asks for one).
 */
export type ChosenTo = Record<string, { to: string | null; area: string | null }>;

/**
 * What the Ask an expert sheet says a question goes to, as `recipientFor` routes it: each subject
 * area's person, and each row whose expert a person chose.
 */
export function askRouting(db: Db, rfp_id: string): { domains: string[]; askTo: Record<string, string>; chosenTo: ChosenTo } {
  const domains = ownedDomains(db);
  const lob = rfpLob(db, rfp_id);
  const askTo: Record<string, string> = {};
  for (const d of domains) {
    const to = routeToOwner(db, d, { lob });
    if (to.person_id) askTo[d] = to.name;
  }
  const chosenOf = chosenExperts(db, rfp_id);
  const chosenTo: ChosenTo = {};
  const rows = db
    .select({ requirement_id: requirements.requirement_id, category: requirements.category, requirement_text: requirements.requirement_text, expert_person_id: requirements.expert_person_id, expert_department_id: requirements.expert_department_id, expert_set_by: requirements.expert_set_by })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), isNotNull(requirements.expert_set_by)))
    .all();
  for (const r of rows) {
    const c = chosenOf(r);
    if (c) chosenTo[r.requirement_id] = { to: c.kind === "person" && c.contact ? c.name : null, area: rowArea(r) };
  }
  return { domains, askTo, chosenTo };
}

function writeEvent(
  db: Db,
  question: SmeQuestionRow,
  event_type: WorkflowEventType,
  actor_type: NonNullable<EventActor["actor_type"]>,
  actor_id: string,
  previous_state: string,
  new_state: string,
  metadata: Record<string, unknown>,
  correlation_id = `sme-${question.sme_question_id}`,
) {
  recordEvent(db, {
    correlation_id,
    rfp_id: question.rfp_id,
    event_type,
    actor_type,
    actor_id,
    previous_state,
    new_state,
    related_object_type: "sme_question",
    related_object_id: question.sme_question_id,
    metadata,
  });
}

/**
 * The model gets the requirement, the open question and enough of the draft to
 * see what is missing, plus who it is writing to. It does not get the SME's
 * email address, because nothing here addresses an email.
 */
export async function draftSmeQuestion(
  db: Db,
  gateway: AiGateway,
  /**
   * `requirement_id` alone asks about a question with no draft, e.g. when the library had nothing
   * relevant. Without `to` it goes to the row's expert (`recipientFor`). `to` names the expert instead: Ask's act passes it only
   * for someone the person @-mentioned, and checks they aren't away first. `actor` is the
   * person the question is drafted for, when one is: Ask's act drafts it as them, on their turn.
   */
  input: { response_item_id?: string; requirement_id?: string; domain: string; open_question: string; correlation_id: string; to?: string; actor?: { actor_id: string } },
): Promise<SmeResult> {
  const item = input.response_item_id ? db.select().from(response_items).where(eq(response_items.response_item_id, input.response_item_id)).get() : undefined;
  if (input.response_item_id && !item) return { ok: false, error: "No such answer." };
  const requirement_id = item?.requirement_id ?? input.requirement_id;
  const requirement = requirement_id ? db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id)).get() : undefined;
  if (!requirement) return { ok: false, error: "That question has no requirement row." };

  let recipient: SmeRecipient;
  if (input.to) {
    const named = db.select().from(people).where(eq(people.person_id, input.to)).get();
    if (!named) return { ok: false, error: "That person is not on People." };
    recipient = { person_id: named.person_id, name: named.name, department: named.department, responsibility: named.rfp_responsibility, routing: "mentioned" };
  } else recipient = recipientFor(db, requirement, input.domain);
  const run = await gateway.generate(
    smeQuestionDrafterTask,
    {
      requirement_id: requirement.requirement_id,
      // The label comes from the solicitation, so only a short plain label ("4.01", "C-3(a)") goes in the trusted half.
      requirement_label: requirement.source_label && /^[\w.()\- ]{1,16}$/.test(requirement.source_label) ? requirement.source_label : null,
      requirement_text: requirement.requirement_text,
      open_question: expertQuestionText(input.open_question),
      draft_excerpt: item ? plainText(item.response_text).slice(0, 600) || null : null,
      domain: input.domain,
      recipient_context: [
        `Addressed to ${recipient.name}${recipient.department ? `, ${recipient.department}` : ""}.`,
        recipient.responsibility ? `They answer for: ${recipient.responsibility}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    { rfp_id: requirement.rfp_id, correlation_id: input.correlation_id },
  );
  if (run.output.status !== "ok" || !run.output.result) {
    const failure = run.output.failure;
    return { ok: false, error: failure ? `${failure.reason_code}: ${failure.summary}` : "The model drafted no question." };
  }

  const draft = run.output.result;
  const question = db
    .insert(sme_questions)
    .values({
      rfp_id: requirement.rfp_id,
      requirement_id: requirement.requirement_id,
      response_item_id: item?.response_item_id ?? null,
      domain: input.domain,
      sme_person_id: recipient.person_id,
      // Nikki reads what would go out, word for word, less any evidence ids the drafter echoed.
      subject: expertQuestionText(draft.subject),
      body: expertQuestionText(draft.body),
      status: "pending_dispatch_approval",
      due_at: usualDueAt(policy.sme.default_question_due_days.value),
      ai_run_id: run.ai_run_id,
    })
    .returning()
    .get();

  writeEvent(
    db,
    question,
    "sme_question.drafted",
    input.actor ? "user" : "system",
    input.actor?.actor_id ?? "review.draftSmeQuestion",
    "draft",
    "pending_dispatch_approval",
    {
      domain: input.domain,
      open_question: input.open_question,
      routing: recipient.routing,
      recipient_name: recipient.name,
      recipient_department: recipient.department,
      suggested_due_days: draft.suggested_due_days,
      response_item_id: item?.response_item_id ?? null,
      requirement_id: requirement.requirement_id,
    },
    input.actor ? input.correlation_id : undefined,
  );
  return { ok: true, question, recipient };
}

/**
 * Undo this turn takes back an expert question Ask drafted in the turn,
 * while it still waits for a person to approve sending it and nothing has happened to it since.
 * Its status goes to withdrawn, and `sme_question.withdrawn` names the drafted event it reverses;
 * the question, its words and the drafter's run stay on the record. One that was approved to send,
 * or that someone worked on since, stays, and Undo goes on past it: nothing else in a turn builds
 * on a question (`alone`).
 */
export const withdrawDraftedQuestion: Reverser = (db, e, by) => {
  const row = e.related_object_id ? db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: "The question is gone, so it cannot be taken back.", alone: true };
  if (row.status === "withdrawn") return { ok: false, why: "It was withdrawn already.", alone: true };
  if (row.status !== "pending_dispatch_approval") return { ok: false, why: "It was approved to send, so it stays.", alone: true };
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    // A take back and its put back (D-506b) leave the question as it was, so they are not work on it.
    .where(and(gt(workflow_events.sequence, e.sequence), eq(workflow_events.related_object_id, row.sme_question_id), notInArray(workflow_events.event_type, ["sme_question.withdrawn", "sme_question.put_back"])))
    .get();
  if (since) return { ok: false, why: "Someone worked on it since, so it stays.", alone: true };
  db.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, row.sme_question_id)).run();
  appendEvent(db, by.principal, {
    event_type: "sme_question.withdrawn",
    rfp_id: row.rfp_id,
    related_object_type: "sme_question",
    related_object_id: row.sme_question_id,
    previous_state: "pending_dispatch_approval",
    new_state: "withdrawn",
    metadata: { ...reverses(e, by), reason: by.reason ?? UNDID, domain: row.domain },
  });
  return { ok: true };
};

/** A due day a person picked while the question waited for approval, which approving keeps; null when none was. */
export function pickedDue(db: Db, question: Pick<SmeQuestionRow, "sme_question_id" | "due_at">): string | null {
  const moved = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, question.sme_question_id), eq(workflow_events.event_type, "sme_question.due_changed")))
    .get();
  return moved ? question.due_at : null;
}

/**
 * Approval and the start of the clock in one step: there is no moment between
 * them in this demo, because approving does not send anything. The status says
 * we are waiting; the due date says how long.
 */
export function approveDispatch(db: Db, input: { sme_question_id: string; approved_by: string; sme_person_id?: string | null; due?: string | null; now?: Date }): SmeUpdate {
  if (!input.approved_by?.trim()) return { ok: false, error: "Dispatch approval needs the person approving it." };
  // D-300: a day picked as it goes out, else the usual days from today.
  const refused = input.due ? dueRefusal(input.due, input.now) : null;
  if (refused) return { ok: false, error: refused };
  const existing = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.sme_question_id)).get();
  if (!existing) return { ok: false, error: "No such question." };
  if (existing.status !== "pending_dispatch_approval") return { ok: false, error: `This question is ${label(existing.status).toLowerCase()}, not waiting for approval.` };
  // With nobody on file for the subject area, the approver names who to ask.
  const picked = !existing.sme_person_id && input.sme_person_id ? db.select().from(people).where(eq(people.person_id, input.sme_person_id)).get() : null;
  if (!existing.sme_person_id && !picked) return { ok: false, error: "Choose who to ask first." };

  const at = (input.now ?? new Date()).toISOString();
  // The clock starts here, not when the question was drafted. A day picked on the send wins; else a day a person picked while it waited stays.
  const moved = !input.due && !!pickedDue(db, existing);
  const question = db
    .update(sme_questions)
    .set({
      status: "awaiting_response",
      dispatch_approved_by: input.approved_by,
      dispatch_approved_at: at,
      ...(input.due ? { due_at: dueAtFor(input.due) } : moved ? {} : { due_at: usualDueAt(policy.sme.default_question_due_days.value, input.now) }),
      ...(picked ? { sme_person_id: picked.person_id } : {}),
    })
    .where(eq(sme_questions.sme_question_id, input.sme_question_id))
    .returning()
    .get();

  writeEvent(db, question, "sme_question.dispatch_approved", "user", input.approved_by, "pending_dispatch_approval", "awaiting_response", {
    domain: question.domain,
    due_at: question.due_at,
    sent: false,
    ...(picked ? { sme_person_id: picked.person_id, picked_by_approver: true } : {}),
  });
  return { ok: true, question };
}

/** D-613: the statuses that take an answer (asked and not withdrawn); a later answer replaces the earlier one. */
export const ANSWERABLE: ReadonlySet<(typeof SME_QUESTION_STATUS)[number]> = new Set(["approved_for_dispatch", "awaiting_response", "overdue", "answered"]);

export function answerRefusal(status: (typeof SME_QUESTION_STATUS)[number]): string | null {
  if (ANSWERABLE.has(status)) return null;
  if (status === "withdrawn") return "This question is withdrawn, so it takes no answer.";
  return "This question was not sent to an expert yet. Send it first, or write the answer in the draft.";
}

/** The answer comes back by whatever means; a person types it here. */
export function recordAnswer(
  db: Db,
  input: { sme_question_id: string; answer_text: string; actor_id: string; reply_read?: SmeReplyRead | null; files?: ReadonlyArray<{ expert_file_read_id: string; file_name: string }> } & EventActor,
): SmeUpdate {
  const existing = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.sme_question_id)).get();
  if (!existing) return { ok: false, error: "No such question." };
  const refused = answerRefusal(existing.status);
  if (refused) return { ok: false, error: refused };
  if (!input.answer_text.trim()) return { ok: false, error: "Paste what the expert said." };

  const at = new Date().toISOString();
  const question = db
    .update(sme_questions)
    .set({ status: "answered", answer_text: input.answer_text, answered_at: at })
    .where(eq(sme_questions.sme_question_id, input.sme_question_id))
    .returning()
    .get();

  writeEvent(db, question, "sme_question.answered", input.actor_type ?? "user", input.actor_id, existing.status, "answered", {
    domain: question.domain,
    was_overdue: existing.status === "overdue",
    characters: input.answer_text.length,
    // D-037: Jev's read of the reply, when one was taken before recording.
    ...(input.reply_read ? { reply_read: input.reply_read } : {}),
    // D-337b2: the files the expert emailed that a writer recorded with this answer.
    ...(input.files?.length ? { expert_file_read_ids: input.files.map((f) => f.expert_file_read_id), file_names: input.files.map((f) => f.file_name) } : {}),
  }, input.correlation_id);
  return { ok: true, question };
}

/** What `setQuestionDue` hands back: the question, and the open links whose due date moved with it. */
export type DueUpdate =
  | { ok: true; question: SmeQuestionRow; changed: boolean; links: Array<{ review_id: string; expires_at: string }> }
  | { ok: false; error: string };

/**
 * A person moves when a question is due, before or after its link is
 * made. The day picked means the end of that day on TSI's clock. An open link on the question
 * takes the same due date, so the expert reads the date the team does; the link's expiry doesn't
 * move, because that is the credential's life and policy sets it. An overdue question given a
 * later day is waiting again. One `sme_question.due_changed` event names the links it moved.
 */
export function setQuestionDue(db: Db, input: { sme_question_id: string; due: string; actor_id: string; now?: Date }): DueUpdate {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const existing = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.sme_question_id)).get();
  if (!existing) return { ok: false, error: "No such question." };
  if (existing.status === "answered" || existing.status === "withdrawn") return { ok: false, error: `This question is ${existing.status}, so it has no due date to move.` };
  const due_at = endOfDayOrNull(input.due);
  if (!due_at) return { ok: false, error: "Choose a due date." };
  const now = input.now ?? new Date();
  if (input.due.trim() < dayInZone(now, teamZone())) return { ok: false, error: "Pick today or a later day." };
  if (existing.due_at === due_at) return { ok: true, question: existing, changed: false, links: [] };

  const waiting = existing.status === "overdue" && instantMs(due_at) > now.getTime();
  const question = db
    .update(sme_questions)
    .set({ due_at, ...(waiting ? { status: "awaiting_response" as const } : {}) })
    .where(eq(sme_questions.sme_question_id, existing.sme_question_id))
    .returning()
    .get();
  const links = db
    .update(review_requests)
    .set({ due_at })
    .where(and(eq(review_requests.sme_question_id, existing.sme_question_id), eq(review_requests.status, "open")))
    .returning({ review_id: review_requests.review_id, expires_at: review_requests.expires_at })
    .all();
  writeEvent(db, question, "sme_question.due_changed", "user", actor_id, existing.status, question.status, {
    domain: question.domain,
    previous_due_at: existing.due_at,
    due_at,
    review_ids: links.map((l) => l.review_id),
  });
  return { ok: true, question, changed: true, links };
}

export const QUESTION_SUBJECT_MAX = 200;
export const QUESTION_BODY_MAX = 4000;

/** What `setQuestionWords` hands back: the question, and whether its link was out already (an email sent then kept the earlier words). */
export type WordsUpdate = { ok: true; question: SmeQuestionRow; changed: boolean; sent: boolean } | { ok: false; error: string };

/** Why a question's words can't change now, or null. Answered and withdrawn questions keep what was asked. */
export function wordsLocked(q: Pick<SmeQuestionRow, "status">): string | null {
  return q.status === "answered" || q.status === "withdrawn" ? `This question is ${q.status}, so its words stay as they were asked.` : null;
}

/**
 * D-210. A person rewrites a drafted question before the expert answers: the subject, the words, or both.
 * The link shows the new words; an email already sent kept the earlier ones. One `sme_question.words_changed`
 * event holds both versions.
 */
export function setQuestionWords(db: Db, input: { sme_question_id: string; subject?: string | null; body?: string | null; actor_id: string }): WordsUpdate {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const existing = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.sme_question_id)).get();
  if (!existing) return { ok: false, error: "No such question." };
  const locked = wordsLocked(existing);
  if (locked) return { ok: false, error: locked };
  const subject = input.subject == null ? existing.subject : input.subject.replace(/\s+/g, " ").trim();
  const body = input.body == null ? existing.body : input.body.trim();
  if (!subject) return { ok: false, error: "Give the question a subject." };
  if (!body) return { ok: false, error: "Write the question." };
  if (subject.length > QUESTION_SUBJECT_MAX) return { ok: false, error: `Keep the subject under ${QUESTION_SUBJECT_MAX} characters.` };
  if (body.length > QUESTION_BODY_MAX) return { ok: false, error: `Keep the question under ${QUESTION_BODY_MAX} characters.` };
  const sent = existing.status !== "draft" && existing.status !== "pending_dispatch_approval";
  if (subject === existing.subject && body === existing.body) return { ok: true, question: existing, changed: false, sent };
  const question = db.update(sme_questions).set({ subject, body }).where(eq(sme_questions.sme_question_id, existing.sme_question_id)).returning().get();
  writeEvent(db, question, "sme_question.words_changed", "user", actor_id, existing.status, question.status, {
    domain: question.domain,
    before: { subject: existing.subject, body: existing.body },
    after: { subject, body },
  });
  return { ok: true, question, changed: true, sent };
}

/**
 * D-614. Why a question cannot be passed to this person, in the words the page shows, or null. The
 * same rule as drafting a question to them (`notAskable`), so one dialog never takes whom another refuses.
 */
export function passRefusal(db: Db, person: { person_id: string; name: string }, now: Date = new Date()): string | null {
  const not = notAskable(db, person.person_id, now);
  if (not?.why === "gone") return `${person.name} cannot be asked any more. Choose someone else.`;
  if (not?.why === "away") return `${person.name} is away through ${shortDay(not.until)}. Choose someone else, or pass it to them once they are back.`;
  return null;
}

/** What `setQuestionExpert` hands back: the question, and how many open links stopped because they were made for the earlier expert. */
export type ExpertUpdate = { ok: true; question: SmeQuestionRow; changed: boolean; links_stopped: number } | { ok: false; error: string };

/**
 * A person changes who is asked, before or after the link is made. An open link was made for the
 * earlier expert, so it stops and the question needs a new one; nothing is sent. The question,
 * its words and its due date stay. One `sme_question.expert_changed` event names both people.
 */
export function setQuestionExpert(db: Db, input: { sme_question_id: string; sme_person_id: string; actor_id: string }): ExpertUpdate {
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const existing = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, input.sme_question_id)).get();
  if (!existing) return { ok: false, error: "No such question." };
  if (existing.status === "answered" || existing.status === "withdrawn") return { ok: false, error: `This question is ${existing.status}, so it cannot be passed to someone else.` };
  const person = db.select().from(people).where(eq(people.person_id, input.sme_person_id)).get();
  if (!person) return { ok: false, error: "Choose someone on People." };
  if (existing.sme_person_id === person.person_id) return { ok: true, question: existing, changed: false, links_stopped: 0 };
  const not = passRefusal(db, person);
  if (not) return { ok: false, error: not };

  const question = db.update(sme_questions).set({ sme_person_id: person.person_id }).where(eq(sme_questions.sme_question_id, existing.sme_question_id)).returning().get();
  const at = new Date().toISOString();
  const links = db
    .update(review_requests)
    .set({ status: "revoked", revoked_by: actor_id, revoked_at: at })
    .where(and(eq(review_requests.sme_question_id, existing.sme_question_id), eq(review_requests.status, "open")))
    .returning({ review_id: review_requests.review_id })
    .all();
  writeEvent(db, question, "sme_question.expert_changed", "user", actor_id, existing.status, question.status, {
    domain: question.domain,
    previous_person_id: existing.sme_person_id,
    sme_person_id: person.person_id,
    review_ids: links.map((l) => l.review_id),
  });
  // D-271: the new person hasn't said yet, so a pass the experts recorded on its gate opens again.
  settleRfp(db, question.rfp_id, actor_id);
  return { ok: true, question, changed: true, links_stopped: links.length };
}

/** Past due and unanswered. The row stays open: overdue is a state, not a close. */
export function markOverdue(db: Db, now = new Date()): SmeQuestionRow[] {
  const due = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.status, "awaiting_response"), lt(sme_questions.due_at, now.toISOString())))
    .all();

  return due.map((row) => {
    const question = db.update(sme_questions).set({ status: "overdue" }).where(eq(sme_questions.sme_question_id, row.sme_question_id)).returning().get();
    writeEvent(db, question, "sme_question.overdue", "system", "review.markOverdue", "awaiting_response", "overdue", {
      domain: question.domain,
      due_at: question.due_at,
      still_open: true,
    });
    return question;
  });
}

export function smeQuestionsFor(db: Db, rfp_id: string): SmeQuestionRow[] {
  return db.select().from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all();
}

/** Distinct domains that have an owner on file, for the question's routing picker. */
export function ownedDomains(db: Db): string[] {
  return [
    ...new Set(
      db
        .select()
        .from(domain_owners)
        .where(isNull(domain_owners.effective_to))
        .all()
        .map((o) => o.domain),
    ),
  ].sort();
}
