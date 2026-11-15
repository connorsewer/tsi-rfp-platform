import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { accounts, expert_documents, people, requirement_gates, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { AWAITING_STATES, CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { firstName } from "@/lib/text/first-name";
import { signInOn } from "@/lib/shell/actor";
import { readInstant } from "@/lib/time/zone";
import { dueWords } from "./due-choice";
import { hasOpenPage } from "./expert-page";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-304. A reminder to an expert whose asks are late or nearly due. The app never sends it: the person
 * who sent the asks copies a ready message (email is off), and the copy is recorded
 * (`expert.reminder_copied`) so the row rests for a day.
 *
 * Who is reminded: the person who approved dispatch. When they have left or can only view, the RFP's
 * Writer (`proposal_writer_ids`, the first one) takes it, never the Deal Owner; with neither, nobody, and
 * the asks stay under Waiting on others for everyone. Nikki can change this: it's this one function.
 */
export const REMIND_WITHIN_MS = DAY_MS;
export const REST_MS = DAY_MS;

const OPEN = ["awaiting_response", "overdue"] as const;

export interface ReminderAsk {
  sme_question_id: string;
  rfp_id: string;
  rfp_name: string;
  /** The ask as the expert sees it: a gate is "Can TSI meet this?", a document is its title. */
  what: string;
  due_at: string;
  overdue: boolean;
  /** A document's items are one ask; its id, so Today knows which "Waiting on others" row it is. */
  expert_document_id: string | null;
}

export interface ExpertReminder {
  person_id: string;
  name: string;
  /** Who the row is for: an actor id or person id. */
  remind: string;
  asks: ReminderAsk[];
  /** The latest copy of a reminder for this expert by this person, while it rests. */
  copied_at: string | null;
}

const pastDeadline = (rfp: { submission_deadline: string | null; submission_timezone: string | null }, now: Date) => {
  const at = readInstant(rfp.submission_deadline, rfp.submission_timezone);
  return !!at && at.getTime() < now.getTime();
};

/** Whether an id can still take the row: a writer who hasn't left, or, with sign-in off, anyone (no accounts). */
function canTake(db: Db, id: string | null | undefined): boolean {
  if (!id) return false;
  const account = db.select().from(accounts).where(or(eq(accounts.actor_id, id), eq(accounts.person_id, id))).get();
  if (!account) return !signInOn();
  return account.role !== "viewer" && !account.turned_off_at;
}

/** Who a reminder for this ask is for, or null for nobody (see above). */
export function reminderOwner(db: Db, approved_by: string | null, writer: string | null | undefined): string | null {
  if (canTake(db, approved_by)) return approved_by;
  return canTake(db, writer) ? (writer ?? null) : null;
}

/** Every open ask that is due within a day or late, grouped by expert, with whom each reminder is for. */
export function expertReminders(db: Db, now: Date = new Date()): ExpertReminder[] {
  const soon = new Date(now.getTime() + REMIND_WITHIN_MS).toISOString();
  const rows = db
    .select({ q: sme_questions, rfp: rfp_opportunities, person: people })
    .from(sme_questions)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, sme_questions.rfp_id))
    .innerJoin(people, eq(people.person_id, sme_questions.sme_person_id))
    .where(and(inArray(sme_questions.status, [...OPEN]), isNotNull(sme_questions.due_at)))
    .all()
    // A sent, closed or past-deadline RFP's asks are moot, as on Today.
    .filter((r) => r.q.due_at! < soon && !CLOSED_STATES.has(r.rfp.lifecycle_state) && !AWAITING_STATES.has(r.rfp.lifecycle_state) && !pastDeadline(r.rfp, now));
  if (!rows.length) return [];
  const gated = new Set(
    db
      .select({ id: requirement_gates.requirement_id })
      .from(requirement_gates)
      .where(inArray(requirement_gates.requirement_id, rows.map((r) => r.q.requirement_id).filter((id): id is string => !!id)))
      .all()
      .map((g) => g.id),
  );
  const docs = new Map(
    db
      .select({ id: expert_documents.expert_document_id, title: expert_documents.title })
      .from(expert_documents)
      .where(inArray(expert_documents.expert_document_id, rows.map((r) => r.q.expert_document_id).filter((id): id is string => !!id)))
      .all()
      .map((d) => [d.id, d.title] as const),
  );
  const out = new Map<string, ExpertReminder>();
  const seenDocs = new Set<string>();
  for (const { q, rfp, person } of rows) {
    const remind = reminderOwner(db, q.dispatch_approved_by, rfp.proposal_writer_ids[0]);
    if (!remind) continue;
    const key = `${remind}|${person.person_id}`;
    const r = out.get(key) ?? { person_id: person.person_id, name: person.name, remind, asks: [], copied_at: null };
    // A document's items are one ask to the expert: its title, due with its soonest item.
    if (q.expert_document_id) {
      if (seenDocs.has(`${key}|${q.expert_document_id}`)) continue;
      seenDocs.add(`${key}|${q.expert_document_id}`);
    }
    const what = q.expert_document_id ? (docs.get(q.expert_document_id) ?? q.subject) : q.requirement_id && gated.has(q.requirement_id) ? `Can TSI meet this? ${q.subject.replace(/^Can TSI meet this\?\s*/i, "")}` : q.subject;
    r.asks.push({ sme_question_id: q.sme_question_id, rfp_id: rfp.rfp_id, rfp_name: rfp.rfp_name, what, due_at: q.due_at!, overdue: q.due_at! < now.toISOString(), expert_document_id: q.expert_document_id });
    out.set(key, r);
  }
  for (const r of out.values()) {
    r.asks.sort((a, b) => a.due_at.localeCompare(b.due_at));
    const last = lastCopy(db, r.remind, r.person_id);
    r.copied_at = last && now.getTime() - Date.parse(last) < REST_MS ? last : null;
  }
  return [...out.values()].sort((a, b) => a.asks[0].due_at.localeCompare(b.asks[0].due_at));
}

/**
 * When the row's owner last copied a reminder for this expert. The owner can be an actor id (the approver) or a
 * person id (the Writer), so the copy records whom it was for (`metadata.remind`); older copies match on actor.
 */
function lastCopy(db: Db, remind: string, person_id: string): string | null {
  const copies = db
    .select({ at: workflow_events.event_at, actor: workflow_events.actor_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "expert.reminder_copied"), eq(workflow_events.related_object_id, person_id)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  return copies.find((c) => (c.metadata as { remind?: string } | null)?.remind === remind || c.actor === remind)?.at ?? null;
}

/** The reminders for one person (by any of their ids). */
export const remindersFor = (db: Db, ids: readonly string[], now: Date = new Date()): ExpertReminder[] => expertReminders(db, now).filter((r) => ids.includes(r.remind));

/**
 * The message, ready to paste, in the sender's voice. Only this expert's own asks, the due in D-300's words,
 * a gate as "Can TSI meet this?", and never the link: a token is shown once, so it points to the link they have.
 */
export function reminderText(db: Db, r: ExpertReminder, sender: string, now: Date = new Date()): string {
  const lines = r.asks.map((a) => `- ${a.rfp_name}: ${a.what} ${a.overdue ? "It was due by" : "It is due by"} ${dueWords(a.due_at)}.`);
  // A stopped link gets no promise here: the person makes the new one on the page and sends it with this.
  const link = hasOpenPage(db, r.person_id, now) ? ["", "You can find it on the expert link I sent you before. If you lost the link, tell me and I will send a new one."] : [];
  const many = r.asks.length > 1;
  return [`Hi ${firstName(r.name)},`, "", `A reminder about ${many ? `the ${r.asks.length} things` : "the one thing"} waiting for you from TSI:`, "", ...lines, ...link, "", "Thanks,", firstName(sender)].join("\n");
}

/** Records that a person copied a reminder for an expert. Nothing is sent. */
export function recordReminderCopy(db: Db, input: { actor_id: string; person_id: string; sme_question_ids: string[]; remind?: string; now?: Date }) {
  return recordEvent(db, {
    correlation_id: `remind-${input.person_id}`,
    rfp_id: null,
    event_type: "expert.reminder_copied",
    actor_type: "user",
    actor_id: input.actor_id,
    previous_state: null,
    new_state: null,
    reason: null,
    related_object_type: "person",
    related_object_id: input.person_id,
    metadata: { sme_question_ids: input.sme_question_ids, remind: input.remind ?? input.actor_id, sent: false },
  });
}
