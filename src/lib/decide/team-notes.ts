import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { intake_events, review_requests, workflow_events } from "@/lib/domain/schema";
import { ROUTE_ANSWER_LABEL, type RouteAnswer } from "@/lib/intake/route-link";

/**
 * D-194 step 1 (sales feedback, design note 3a). What the team knows that the RFP doesn't say,
 * read where the bid decision is made. Nothing new is typed anywhere but Decision: the note a
 * person leaves when converting an Intake item, the answer someone sends back on a routed link,
 * and a note added for the package on Decision itself. Each is kept where it was written (the
 * intake review's event, the review request, a `decision.team_note_added` event); this reads them
 * together, oldest first.
 *
 * The package (AI-TASK-006) reads them as the team's judgment, fenced as untrusted text, since
 * people paste emails into these boxes. Decision and the go/no-go summary show them in the
 * person's own words, with their name, where they wrote it and when.
 */

export type TeamNoteSource = "intake" | "routed" | "decision";

export interface TeamNote {
  /** The record it is kept on: the event, or the review request for a routed answer. */
  id: string;
  source: TeamNoteSource;
  /** The person's words. For a routed answer, the answer and the sentence with it. */
  text: string;
  by: string;
  at: string;
  /** Ask added it, for the person named in `by`. */
  via_ask: boolean;
}

/** The longest note a person adds on Decision. Long enough for a pasted email paragraph. */
export const TEAM_NOTE_MAX = 2_000;

export const NOTE_ADDED = "decision.team_note_added" as const;
export const NOTE_WITHDRAWN = "decision.team_note_withdrawn" as const;

/** Where a note was written, in a few words, for the line under it. */
export const NOTE_SOURCE_WORDS: Record<TeamNoteSource, string> = {
  intake: "From Intake",
  routed: "Answer to a routed link",
  decision: "Note for the package",
};

const CONVERTING = new Set(["converted_to_rfp_opportunity", "added_to_rfp"]);

const routedText = (answer: string | null, note: string | null) => {
  const said = answer && Object.hasOwn(ROUTE_ANSWER_LABEL, answer) ? ROUTE_ANSWER_LABEL[answer as RouteAnswer] : null;
  return [said ? `${said}.` : null, note?.trim() || null].filter(Boolean).join(" ");
};

export function teamNotes(db: Db, rfp_id: string): TeamNote[] {
  const items = db.select({ id: intake_events.intake_event_id }).from(intake_events).where(eq(intake_events.converted_rfp_id, rfp_id)).all().map((r) => r.id);

  const fromIntake: TeamNote[] = items.length
    ? db
        .select()
        .from(workflow_events)
        .where(and(inArray(workflow_events.intake_event_id, items), eq(workflow_events.event_type, "intake_event.reviewed"), isNotNull(workflow_events.reason)))
        .all()
        .filter((e) => CONVERTING.has(String((e.metadata as { review_outcome?: unknown } | null)?.review_outcome)) && !!e.reason?.trim())
        .map((e) => ({ id: e.event_id, source: "intake", text: e.reason!.trim(), by: e.actor_id, at: e.event_at, via_ask: viaAsk(e) }))
    : [];

  const routed: TeamNote[] = items.length
    ? db
        .select()
        .from(review_requests)
        .where(and(eq(review_requests.target_type, "intake_event"), inArray(review_requests.target_id, items), eq(review_requests.status, "completed")))
        .all()
        .flatMap((r) => {
          const text = routedText(r.action, r.reason);
          return text ? [{ id: r.review_id, source: "routed" as const, text, by: r.reviewer_person_id, at: r.completed_at ?? r.created_at, via_ask: false }] : [];
        })
    : [];

  const added = withoutReversed(
    db
      .select()
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, [NOTE_ADDED, NOTE_WITHDRAWN])))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  )
    .filter((e) => e.event_type === NOTE_ADDED && !!e.reason?.trim())
    .map((e): TeamNote => ({ id: e.event_id, source: "decision", text: e.reason!.trim(), by: e.actor_id, at: e.event_at, via_ask: viaAsk(e) }));

  return [...fromIntake, ...routed, ...added].sort((a, b) => a.at.localeCompare(b.at));
}

const viaAsk = (e: Pick<WorkflowEventRow, "metadata">) => (e.metadata as { via?: unknown } | null)?.via === "ask";

/** Whether a note came after `at`: the package was made before the team said it. */
export const notesAfter = (notes: readonly TeamNote[], at: string) => notes.filter((n) => n.at > at).length;

/** A note for the package, from Decision or from Ask. The words go on the record as the person typed them. */
export function addTeamNote(db: Db, principal: Principal, input: { rfp_id: string; text: string }): WorkflowEventRow {
  const text = input.text.trim();
  if (!text) throw new Error("Write the note first.");
  if (text.length > TEAM_NOTE_MAX) throw new Error(`Keep the note under ${TEAM_NOTE_MAX.toLocaleString("en-US")} characters.`);
  return appendEvent(db, principal, {
    rfp_id: input.rfp_id,
    event_type: NOTE_ADDED,
    reason: text,
    metadata: { chars: text.length },
  });
}

/** Undo this turn takes back a note Ask added: its withdrawal is appended, and the pair reads as never made. */
export const withdrawTeamNote: Reverser = (db, e, by) => {
  if (!e.rfp_id) return { ok: false, why: "That RFP is gone." };
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: NOTE_WITHDRAWN,
    reason: UNDID,
    metadata: reverses(e, by),
  });
  return { ok: true };
};

export const TEAM_NOTE_REVERSERS = { [NOTE_ADDED]: withdrawTeamNote } satisfies Record<string, Reverser>;

/**
 * The notes as the package reads them: who wrote each and when, in the task input (the app's own
 * record), and the words themselves fenced as untrusted, one segment each. Null with no notes.
 */
export function packageNotes(notes: readonly TeamNote[], name: (actor_id: string) => string): { owner_input: string | null; segments: UntrustedText[] } {
  if (!notes.length) return { owner_input: null, segments: [] };
  const lines = notes.map((n) => `- team_note ${n.id}: ${name(n.by)}${n.via_ask ? " (added through Ask)" : ""}, ${n.at.slice(0, 10)}, ${NOTE_SOURCE_WORDS[n.source].toLowerCase()}; words in untrusted segment team_note ${n.id}.`);
  return {
    owner_input: [`Notes from TSI's team (${notes.length}), oldest first:`, ...lines].join("\n"),
    segments: notes.map((n) => ({ source_object_type: "team_note", source_object_id: n.id, text: n.text })),
  };
}
