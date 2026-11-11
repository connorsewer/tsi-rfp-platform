import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { exhibit_ties, requirements, rfp_exhibits } from "@/lib/domain/schema";
import { destinations, pointsToForm } from "@/lib/extract/destinations";

/**
 * D-480. The one rule for "this question is done", and every count of it. A question is done when
 * its latest answer is approved by a person, or when its place is filled without a written answer:
 * a File upload question with an exhibit in its slot (D-222), or a question a person sent to the
 * buyer's form with that form tied as an exhibit (D-426). Nobody approves a filled slot, so the
 * pages say "done" for these counts and keep "approved" for written answers a person approved.
 *
 * The rule lives here once, in TypeScript, because where an answer goes (a heading's destination
 * reaches the rows under it) is worked out in TypeScript. Every count reads `questionStates`;
 * `question-done.test.ts` fails when a file spells out its own "approved or final" check.
 */

/** The statuses that mean a person approved the written answer. Nothing writes "final" today; it is kept so a later final approval still counts. */
export const APPROVED_STATUSES = ["approved", "final"] as const;

/** Whether an answer's status means a person approved it. */
export const isApprovedStatus = (status: string | null | undefined): boolean => status === "approved" || status === "final";

export interface QuestionState {
  requirement_id: string;
  /** The question's owner (`proposed_domain_owner_id`), null when nobody owns it. */
  owner: string | null;
  /** The slot is filled: a File upload or buyer-form question with an exhibit tied. */
  slotFilled: boolean;
  /** The latest written answer is approved by a person. */
  approved: boolean;
  /** There is a written answer of any status, or the slot is filled. */
  drafted: boolean;
  /** Approved, or the slot filled. */
  done: boolean;
  /** When it became done: the approval, else the tie. Null while not done. */
  doneAt: string | null;
}

/** Every question of one RFP, in one read, with where it stands. */
export function questionStates(db: Db, rfp_id: string): QuestionState[] {
  const questions = db
    .select({ id: requirements.requirement_id, type: requirements.response_type, owner: requirements.proposed_domain_owner_id })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  if (!questions.length) return [];
  const latest = latestResponses(db, rfp_id);
  const tiedAt = new Map<string, string>();
  for (const t of db
    .select({ requirement_id: exhibit_ties.requirement_id, at: exhibit_ties.tied_at })
    .from(exhibit_ties)
    .innerJoin(rfp_exhibits, eq(rfp_exhibits.exhibit_id, exhibit_ties.exhibit_id))
    .where(and(eq(exhibit_ties.rfp_id, rfp_id), isNull(exhibit_ties.untied_at), isNull(rfp_exhibits.taken_off_at)))
    .all()) {
    const was = tiedAt.get(t.requirement_id);
    if (!was || t.at < was) tiedAt.set(t.requirement_id, t.at);
  }
  // Destinations are read only when some question could be done by a form (it walks the whole outline).
  const places = tiedAt.size ? destinations(db, rfp_id) : new Map();
  return questions.map((q) => {
    const answer = latest.get(q.id);
    const approved = isApprovedStatus(answer?.status);
    const tie = tiedAt.get(q.id) ?? null;
    const slotFilled = !!tie && (q.type === "file_upload" || pointsToForm(places.get(q.id)));
    const done = approved || slotFilled;
    const approvedAt = approved ? (answer!.final_approved_at ?? answer!.owner_approved_at ?? answer!.created_at) : null;
    return { requirement_id: q.id, owner: q.owner, slotFilled, approved, drafted: !!answer || slotFilled, done, doneAt: done ? (approvedAt ?? tie) : null };
  });
}

export interface DoneCounts {
  questions: number;
  done: number;
  drafted: number;
  /** Written answers a person approved. */
  approved: number;
  /** Written answers drafted and waiting for a person's approval. */
  toApprove: number;
}

export function countDone(states: readonly QuestionState[]): DoneCounts {
  let done = 0;
  let drafted = 0;
  let approved = 0;
  for (const s of states) {
    if (s.done) done++;
    if (s.drafted) drafted++;
    if (s.approved) approved++;
  }
  return { questions: states.length, done, drafted, approved, toApprove: drafted - done };
}

/** The counts for one RFP. */
export const doneCounts = (db: Db, rfp_id: string): DoneCounts => countDone(questionStates(db, rfp_id));

/** The counts per owner; questions with no owner are under null, so the rows add up to the RFP's count. */
export function doneByOwner(db: Db, rfp_id: string): Map<string | null, DoneCounts> {
  const by = new Map<string | null, QuestionState[]>();
  for (const s of questionStates(db, rfp_id)) by.set(s.owner, [...(by.get(s.owner) ?? []), s]);
  return new Map([...by].map(([owner, states]) => [owner, countDone(states)]));
}
