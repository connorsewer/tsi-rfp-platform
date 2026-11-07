import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { leaveTurnCards } from "@/lib/actions/cards";
import type { ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { definitions } from "@/lib/actions/registry";
import type { Reverser } from "@/lib/actions/reverse";
import { decideProposed } from "@/lib/changes/proposed";
import { PLAN_REVERSERS } from "@/lib/decide/plan-undo";
import { DRAFTING_REVERSERS } from "@/lib/draft/drafting-undo";
import { PROPOSAL_REVERSERS } from "@/lib/export/proposal/proposal-undo";
import { REGISTRY_REVERSERS } from "@/lib/facts/registry-undo";
import { REQUIREMENT_REVERSERS } from "@/lib/extract/requirement-undo";
import { GATE_REVERSERS } from "@/lib/extract/gate-mark";
import { DESTINATION_REVERSERS } from "@/lib/extract/destinations";
import { HEADING_PRINT_REVERSERS } from "@/lib/extract/heading-print";
import { QUESTION_PRINT_REVERSERS } from "@/lib/extract/question-print";
import { MATRIX_REVERSERS } from "@/lib/export/matrix";
import { EXHIBIT_PLACE_REVERSERS } from "@/lib/exhibits/exhibit-place";
import { FORM_REVERSERS } from "@/lib/extract/form-edit";
import { REVIEW_REVERSERS } from "@/lib/review/review-undo";
import { EXPERT_DOCUMENT_REVERSERS } from "@/lib/review/expert-document-view";
import { PACKAGE_REVERSERS } from "@/lib/ingest/package-undo";
import { reverseDetailsEdited } from "@/lib/rfp/details-undo";
import { reverseNextStep } from "@/lib/rfp/next-step";
import { LIBRARY_REVERSERS } from "@/lib/library/library-undo";
import { withdrawDraftedQuestion } from "@/lib/review/sme";
import { BUYER_REVERSERS } from "@/lib/rfp/buyer-undo";
import { reverseOwners } from "@/lib/rfp/owner";
import { DIRECTORY_REVERSERS } from "@/lib/people/directory-undo";
import { reverseRename } from "@/lib/people/area-undo";
import { TEAM_NOTE_REVERSERS } from "@/lib/decide/team-notes";
import { PROPOSE_REVERSERS } from "@/lib/facts/propose";
import { INSIGHT_REVERSERS } from "@/lib/insights/kept-undo";
import { EXHIBIT_REVERSERS } from "@/lib/exhibits/undo";
import { chargeOf, chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { ask_turns, jobs, proposed_changes, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { withExpiry, isJobLive } from "@/lib/extract/jobs";
import { txDb } from "@/lib/domain/tx";
import { provisionOf } from "@/lib/library/artifacts";
import { label } from "@/lib/rfp/labels";
import { isClosed } from "@/lib/rfp/lifecycle";
import { sectionName } from "@/lib/write/section-name";
import { reverseSectionEvent } from "@/lib/write/sections";
import { COMMENT_REVERSERS } from "@/lib/comments/comment-undo";
import { withdrawDraft, withdrawRestored } from "./draft-undo";

/**
 * Undo this turn. Ask runs an act itself only when this can reverse it
 * (D-181's press rule), so every act a turn ran, and every act its maker pressed on one of its
 * cards, wrote events that name the turn (`turn_id`, from the charge). Undo finds them by that exact
 * id, never a prefix, and takes the turn's changes back as a stack: newest first, each one whole
 * (its events under one savepoint) or not at all. It stops at the first change that can't come
 * back, a record someone changed since or an RFP closed since, and says which changes it took back
 * and which stay, so nothing is left half done and nothing older is reversed under a newer change.
 *
 * Acts the person pressed on the turn's cards that can't be undone stay, and Undo lists them; they
 * never stop it. Draft all pressed on the turn's card is undone draft by draft: each untouched draft
 * is withdrawn, and one someone has touched stays without keeping the others (`./draft-undo`). Undo
 * waits while the run is still drafting. A card the turn left waiting is dismissed, so nothing from an undone turn can be
 * pressed later. New words the turn proposed for an answer that still wait are withdrawn, as a
 * rejection; words someone accepted are the answer's version now, and stay with the others.
 *
 * The reverses are Undo's own, never a run through an act's door (`runAction`): they need Ask on and
 * a person who can write, not Ask's acts (`askActsOn`), so a person can still take back what Ask did
 * after the switch goes off. Only the person whose turn it was may undo it. Its events say
 * `via: "ask"`, name what they reverse, and carry no turn, so they are never a turn's own writes.
 */

/** Every event Undo this turn can reverse, by type: what the acts with `undo: "reversed"` write. */
export const REVERSERS: Partial<Record<WorkflowEventType, Reverser>> = {
  ...PLAN_REVERSERS,
  ...REQUIREMENT_REVERSERS,
  ...GATE_REVERSERS,
  ...DESTINATION_REVERSERS,
  ...HEADING_PRINT_REVERSERS,
  ...QUESTION_PRINT_REVERSERS,
  ...MATRIX_REVERSERS,
  ...EXHIBIT_PLACE_REVERSERS,
  ...FORM_REVERSERS,
  ...DRAFTING_REVERSERS,
  ...PROPOSAL_REVERSERS,
  ...REGISTRY_REVERSERS,
  ...REVIEW_REVERSERS,
  ...BUYER_REVERSERS,
  ...PACKAGE_REVERSERS,
  "rfp.details_edited": reverseDetailsEdited,
  "rfp.next_step_set": reverseNextStep,
  ...LIBRARY_REVERSERS,
  "section.marked_ready": reverseSectionEvent,
  "section.reopened": reverseSectionEvent,
  "response_item.drafted": withdrawDraft,
  "response_item.edited": withdrawRestored,
  "sme_question.drafted": withdrawDraftedQuestion,
  // The RFP header and the expert directory.
  "rfp.owner_assigned": reverseOwners,
  ...DIRECTORY_REVERSERS,
  "subject_area.renamed": reverseRename,
  // D-194: a note for the decision package.
  ...TEAM_NOTE_REVERSERS,
  ...PROPOSE_REVERSERS,
  // D-211: comments Ask wrote, changed or settled as the person.
  ...COMMENT_REVERSERS,
  // D-217: a table kept on, or taken off, the person's Insights.
  ...INSIGHT_REVERSERS,
  // D-222: the RFP's exhibits.
  ...EXHIBIT_REVERSERS,
  // D-270: a document review closed.
  ...EXPERT_DOCUMENT_REVERSERS,
};

/** The reverser for one event, when Undo this turn takes it: one of a kind it reverses, and one its reverser takes. */
export function reverserOf(e: WorkflowEventRow): Reverser | undefined {
  const r = REVERSERS[e.event_type];
  return r && (!r.takes || r.takes(e)) ? r : undefined;
}

/** Where a turn's changes stand, for the panel: how many Undo can still take back, and how many it has. */
export interface TurnUndo {
  open: number;
  undone: number;
}

/** One change Undo left in place, and why. */
export interface Kept {
  what: string;
  why: string;
}

/** What an undo did: the changes it took back, newest first, and the ones that stay. */
export interface UndoReport {
  reversed: string[];
  kept: Kept[];
  dismissed: number;
  /** Proposed words the turn left waiting, withdrawn. */
  withdrawn: number;
  undo: TurnUndo;
  refresh: string[];
}

/** Every change came back. When one couldn't, Undo refuses `moved_on` with the same report. */
export type Undone = ({ ok: true; message: string } & UndoReport) | (ActionRefusal & Partial<UndoReport>);

const quoted = (v: unknown) => `“${typeof v === "string" && v ? v : "an item"}”`;
const words = (status: unknown) => (status ? label(String(status)).toLowerCase() : "a new status");

/** What one change did, in a few words, for the list Undo shows. `answer` names a question as the page does ("3.2"). */
function whatOf(e: WorkflowEventRow, answer: (requirement_id: string) => string): string {
  const m = (e.metadata ?? {}) as Record<string, unknown>;
  const t = quoted(m.title);
  // A requirement as its page names it ("3.2", or "#40"), read before the change comes back.
  const row = e.related_object_type === "requirement" && e.related_object_id ? answer(e.related_object_id) : "a requirement";
  // The question an answer's version belongs to, as the page names it.
  const q = typeof m.requirement_id === "string" ? answer(m.requirement_id) : "an answer";
  switch (e.event_type) {
    case "task.owner_assigned":
      return m.owner_id ? `Assigned ${t}` : `Gave ${t} back to its role`;
    case "task.status_changed":
      return `Set ${t} to ${words(m.status)}`;
    case "task.renamed":
      return `Renamed ${quoted(m.previous_title)} to ${t}`;
    case "task.due_changed":
      return `Moved the due date of ${t}`;
    case "task.added":
      return `Added ${t}`;
    case "task.removed":
      return `Removed ${t}`;
    case "milestone.renamed":
      return `Renamed the milestone ${quoted(m.previous_title)} to ${t}`;
    case "milestone.date_changed":
      return `Moved the milestone ${t}`;
    case "milestone.status_changed":
      return `Set the milestone ${t} to ${words(m.status)}`;
    case "section.marked_ready":
      return `Marked ${sectionName({ label: (m.label as string | null) ?? null, title: (m.title as string | null) ?? null })} ready`;
    case "section.reopened":
      return `Reopened ${sectionName({ label: (m.label as string | null) ?? null, title: (m.title as string | null) ?? null })}`;
    case "response_item.drafted":
      if (m.source === "same_question") return `Copied the same answer into ${q}`;
      if (m.source === "last_time") return `Started ${q} from the ${typeof m.from_year === "string" ? `${m.from_year} ` : ""}submission`;
      return typeof m.version === "number" && m.version > 1 ? `Drafted version ${m.version} of ${q}` : `Drafted ${q}`;
    case "response_item.edited":
      if (m.figure === "inserted") return `Put ${quoted(m.exhibit)} in ${q}'s answer`;
      if (m.figure === "removed") return `Took ${quoted(m.exhibit)} out of ${q}'s answer`;
      if (m.figure === "moved") return `Moved ${quoted(m.exhibit)} in ${q}'s answer`;
      return `Brought back version ${typeof m.restored_from === "number" ? m.restored_from : "an earlier version"}'s words for ${q}`;
    case "requirement.owner_assigned":
      return m.owner_id ? `Assigned ${row}` : `Cleared the owner of ${row}`;
    case "comment.added":
      return `Commented on ${q}`;
    case "comment.replied":
      return `Replied to a comment on ${q}`;
    case "comment.edited":
      return `Changed a comment's words on ${q}`;
    case "comment.resolved":
      return `Resolved a comment on ${q}`;
    case "comment.reopened":
      return `Opened a comment on ${q} again`;
    case "comment.withdrawn":
      return `Withdrew a comment on ${q}`;
    case "drafting.notes_saved":
      return e.new_state ? "Saved the drafting notes" : "Cleared the drafting notes";
    case "package.missing_handled":
      return `Marked ${quoted(m.item)} handled`;
    case "package.missing_reopened":
      return `Put ${quoted(m.item)} back on the Suspected missing list`;
    case "package_item.corrected":
      return `Corrected ${quoted(m.original_filename)}`;
    case "rfp.details_edited": {
      const after = Object.keys((m.after ?? {}) as object);
      return after.length === 1 && after[0] === "submission_method" ? "Said how the RFP is submitted" : "Changed the RFP's details";
    }
    case "rfp.next_step_set":
      return e.new_state && (m.after as { next_action_set?: unknown } | undefined)?.next_action_set ? `Set the next step to ${quoted(e.new_state)}` : "Took the next step off";
    case "proposal.settings_saved":
      return "Saved the branded proposal's details";
    case "fact.details_set":
      return `Changed the name or unit of ${quoted((m.before as { label?: unknown } | undefined)?.label ?? m.label)}`;
    case "fact.owner_set":
      return m.owner_id ? `Set the owner of ${quoted(m.label)}` : `Cleared the owner of ${quoted(m.label)}`;
    case "sme_question.drafted":
      return `Drafted a question${m.routing === "unassigned" || typeof m.recipient_name !== "string" ? "" : ` to ${m.recipient_name}`} about ${typeof m.requirement_id === "string" ? answer(m.requirement_id) : "an answer"}`;
    case "requirement.added":
      return `Added ${row}`;
    case "requirement.edited":
      if (typeof m.joined === "string") return `Joined ${answer(m.joined)} into ${row}`;
      if (Array.isArray(m.changed) && m.changed.length === 1 && m.changed[0] === "mandatory_level") return `Changed the requirement level of ${row}`;
      return Array.isArray(m.changed) && m.changed.length === 1 && m.changed[0] === "kind" ? `Changed the type of ${row}` : `Corrected ${row}`;
    case "requirement.removed":
      return typeof m.joined_into === "string" ? `Took ${row} off the list, joined into ${answer(m.joined_into)}` : `Removed ${row}`;
    case "requirement_gate.added":
      return `Made ${q} a gate`;
    case "requirement_gate.removed":
      return `Removed ${q} as a gate`;
    case "requirement_gate.category_changed":
      return `Changed the category of ${q}'s gate`;
    case "requirement.heading_print_set":
      return m.after ? `Changed where ${row} goes in the proposal` : `Gave ${row} back its suggested place in the proposal`;
    case "requirement.question_print_set":
      return m.after === false ? `Left the words of ${row} out of the response` : `Put the words of ${row} back in the response`;
    case "requirement.destination_set":
      return m.how === "confirmed" ? `Confirmed where ${row} goes` : m.after ? `Changed where ${row} goes` : `Gave ${row} back its heading's place`;
    case "required_artifact.added":
      return `Added ${quoted(m.artifact)} to the forms`;
    case "required_artifact.removed":
      return `Took ${quoted(m.artifact)} off the forms`;
    case "required_artifact.provided": {
      const source = provisionOf(m);
      if (source === "key_personnel") return `Attached people's files to ${quoted(m.artifact)}`;
      if (source === "exhibit") return `Chose ${quoted(m.file)} as the file for ${quoted(m.artifact)}`;
      return source === "library" ? `Attached ${quoted(m.file)} to ${quoted(m.artifact)}` : `Marked ${quoted(m.artifact)} provided`;
    }
    case "required_artifact.cleared":
      return `Cleared ${quoted(m.artifact)}`;
    case "required_artifact.edited":
      return typeof m.renamed_to === "string" ? `Renamed the form ${quoted(m.artifact)} to ${quoted(m.renamed_to)}` : `Corrected the form ${quoted(m.artifact)}`;
    case "required_artifact.unmerged":
      return `Listed ${quoted(m.artifact)} separately from ${quoted(m.kept)}`;
    case "sme_question.words_changed":
      return "Changed an expert question's words";
    case "sme_question.due_changed":
      return "Moved an expert question's due date";
    case "buyer_question.drafted":
      return typeof m.suggestion === "string" ? `Added the suggested question ${quoted(m.question)} for the buyer` : `Added the question ${quoted(m.question)} for the buyer`;
    case "buyer_question.edited":
      return `Changed the words of the question ${quoted(m.before)} for the buyer`;
    case "buyer_question.withdrawn":
      return `Dropped the question ${quoted(m.question)} for the buyer`;
    case "buyer_question.suggestion_dropped":
      return `Dropped the suggested question ${quoted(m.question)}`;
    case "buyer_question.addendum_answer_dropped":
      return "Dropped an answer found in an addendum";
    case "rfp.owner_assigned":
      return "Set the RFP's owners";
    case "person.away_set":
      return e.new_state ? `Marked ${typeof m.name === "string" ? m.name : "someone"} away through ${e.new_state}` : `Marked ${typeof m.name === "string" ? m.name : "someone"} back`;
    case "domain_owner.named":
      return `Named ${typeof m.name === "string" ? m.name : "someone"} the ${m.role === "primary" ? "owner" : "backup"} for ${typeof m.subject === "string" ? m.subject : String(m.domain ?? "a subject area").replace(/_/g, " ")}`;
    case "subject_area.renamed":
      return `Renamed ${e.previous_state ? quoted(e.previous_state) : "a subject area"} to ${quoted(e.new_state ?? "")}`;
    case "content.owner_assigned":
      return m.owner_id ? `Set the owner of ${t}` : `Cleared the owner of ${t}`;
    case "content.retagged":
      return m.field === "content_type" ? `Changed the type of ${t}` : `Changed the ${m.field === "domain_tags" ? "topics" : "line of business"} of ${t}`;
    case "content.review_date_set":
      return `Set the recheck date of ${t}`;
    case "content.review_cadence_set":
      return `Set how often ${t} is rechecked`;
    case "content.restricted_set":
      return Array.isArray(m.after) && m.after.length ? `Marked ${t} restricted` : `Lifted the restriction on ${t}`;
    case "content.one_client_set":
      return m.mark_after ? `Marked ${t} as ${(m.mark_after as { value?: unknown }).value ? "written for one client" : "general"}` : `Took the one-client mark off ${t}`;
    case "content.document_details_set":
      return `Corrected the details of ${t}`;
    case "content.edited": {
      const save = (m.entry_save ?? {}) as Record<string, unknown>;
      return `Saved version ${typeof m.version === "number" ? m.version : "a new version"} of ${quoted(save.title)}`;
    }
    case "decision.team_note_added":
      return "Added a note for the decision package";
    case "fact.new_proposed":
      return `Proposed ${quoted(m.statement)} as a new fact`;
    case "insight_table.kept":
      return `Kept ${t} on your Insights`;
    case "insight_table.removed":
      return `Took ${t} off your Insights`;
    default:
      return "A change";
  }
}

/** A later event of the same change, said of the record the first named: "and moved its due date". */
function alsoOf(e: WorkflowEventRow, answer: (requirement_id: string) => string): string {
  const m = (e.metadata ?? {}) as Record<string, unknown>;
  switch (e.event_type) {
    case "task.owner_assigned":
      return m.owner_id ? "assigned it" : "gave it back to its role";
    case "task.status_changed":
    case "milestone.status_changed":
      return `set it to ${words(m.status)}`;
    case "task.renamed":
    case "milestone.renamed":
      return `renamed it to ${quoted(m.title)}`;
    case "task.due_changed":
      return "moved its due date";
    case "milestone.date_changed":
      return "moved its date";
    default:
      return whatOf(e, answer).replace(/^./, (c) => c.toLowerCase());
  }
}

/** What one change did, naming every event in it, oldest first: "Renamed “A” to “B” and moved its due date". `events` are newest first. */
function whatOfChange(events: readonly WorkflowEventRow[], answer: (requirement_id: string) => string): string {
  const [first, ...rest] = [...events].reverse();
  const head = whatOf(first, answer);
  const also = collapseRepeatedChanges(head, rest.map((e) => alsoOf(e, answer)));
  if (!also.length) return head;
  return `${head}${also.length > 1 ? `, ${also.slice(0, -1).join(", ")}` : ""} and ${also.at(-1)}`;
}

/** The same thing done twice reads once: two saves of the proposal's details are "Saved the branded proposal's details". */
const collapseRepeatedChanges = (head: string, also: readonly string[]) => [...new Set(also)].filter((a) => a !== head.replace(/^./, (c) => c.toLowerCase()));

/** One change is the events one act wrote on one record: a new name and a new due date saved together count once. */
const changeOf = (e: Pick<WorkflowEventRow, "correlation_id" | "related_object_id">) => `${e.correlation_id}|${e.related_object_id ?? ""}`;

const turnIdOf = sql`json_extract(${workflow_events.metadata}, '$.turn_id')`;
const undoesOf = sql`json_extract(${workflow_events.metadata}, '$.undoes_turn')`;

/**
 * The events these turns wrote for this person, newest first. By the turn the charge put on each
 * event, not its correlation id: a plan edit keeps its own (`task-edit-…`) and a section its own
 * (`section-…`), so only `turn_id` names the turn on every event an act wrote.
 */
function turnEvents(db: Db, actor_id: string, turn_ids: readonly string[]): WorkflowEventRow[] {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, actor_id), inArray(turnIdOf, [...turn_ids])))
    .orderBy(desc(workflow_events.sequence))
    .all();
}

/** The events an undo of these turns has reversed already, by the id each reversing event names. */
function reversedIds(db: Db, actor_id: string, turn_ids: readonly string[]): Set<string> {
  const rows = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, actor_id), inArray(undoesOf, [...turn_ids])))
    .all();
  return new Set(rows.map((r) => r.metadata.reverses).filter((id): id is string => typeof id === "string"));
}

/** A turn's changes Undo can still take back, newest first, each with its events newest first. */
function openChanges(db: Db, actor_id: string, turn_id: string): Map<string, WorkflowEventRow[]> {
  const done = reversedIds(db, actor_id, [turn_id]);
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of turnEvents(db, actor_id, [turn_id])) {
    if (!reverserOf(e) || done.has(e.event_id)) continue;
    changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  }
  return changes;
}

/** For each turn that changed something Undo can take back, where its changes stand. */
export function undoViews(db: Db, principal: Pick<Principal, "actor_id">, turn_ids: readonly string[]): Record<string, TurnUndo> {
  if (!turn_ids.length) return {};
  const reversed = reversedIds(db, principal.actor_id, turn_ids);
  const byTurn = new Map<string, Map<string, boolean>>();
  for (const e of turnEvents(db, principal.actor_id, turn_ids)) {
    if (!reverserOf(e)) continue;
    const turn = String(e.metadata.turn_id);
    const changes = byTurn.get(turn) ?? new Map<string, boolean>();
    byTurn.set(turn, changes);
    // A change is undone once every event in it is.
    changes.set(changeOf(e), (changes.get(changeOf(e)) ?? true) && reversed.has(e.event_id));
  }
  const views = new Map<string, TurnUndo>(
    [...byTurn].map(([turn, changes]) => {
      const undone = [...changes.values()].filter(Boolean).length;
      return [turn, { open: changes.size - undone, undone }];
    }),
  );
  // Proposed words still waiting count as a change Undo takes back; ones it withdrew, as undone.
  for (const p of turnProposals(db, principal.actor_id, turn_ids)) {
    const v = views.get(p.batch_id) ?? { open: 0, undone: 0 };
    if (p.decision === "pending") v.open++;
    else if (p.decision === "rejected" && p.note === WITHDRAWN) v.undone++;
    else continue;
    views.set(p.batch_id, v);
  }
  return Object.fromEntries(views);
}

/**
 * What a failed turn left behind, for the sentence under it: `nothing` when it
 * wrote no event and made no card or proposal; `undo` when Undo this turn can still take something
 * back; `cards` when all it left is cards still waiting, so nothing of it has run (an act with no
 * reverse, or any act in a marked conversation under `ASK_ACTS_MARKED=cards`); `stays` otherwise.
 */
export type FailedWrote = "nothing" | "undo" | "cards" | "stays";

export function failedWrote(db: Db, principal: Pick<Principal, "actor_id">, turn_ids: readonly string[]): Record<string, FailedWrote> {
  if (!turn_ids.length) return {};
  const wrote = new Set(
    db
      .select({ turn: turnIdOf })
      .from(workflow_events)
      .where(inArray(turnIdOf, [...turn_ids]))
      .all()
      .map((r) => String(r.turn)),
  );
  const made = db.select().from(proposed_changes).where(inArray(proposed_changes.batch_id, [...turn_ids])).all();
  const undo = undoViews(db, principal, turn_ids);
  return Object.fromEntries(
    turn_ids.map((turn): [string, FailedWrote] => {
      const mine = made.filter((p) => p.batch_id === turn);
      if (!wrote.has(turn) && !mine.length) return [turn, "nothing"];
      if ((undo[turn]?.open ?? 0) > 0) return [turn, "undo"];
      if (!wrote.has(turn) && mine.every((p) => p.action !== null && p.decision === "pending")) return [turn, "cards"];
      return [turn, "stays"];
    }),
  );
}

/** The note a proposal Undo withdrew keeps, so the turn reads as undone. */
const WITHDRAWN = "Withdrawn when its turn was undone.";
/** Why nothing on a closed RFP comes back. */
const CLOSED = "The RFP is closed now, so nothing on it changes.";

/** The answer words these turns proposed for this person: text changes, batched by turn. */
function turnProposals(db: Db, actor_id: string, turn_ids: readonly string[]) {
  return db
    .select()
    .from(proposed_changes)
    .where(and(inArray(proposed_changes.batch_id, [...turn_ids]), isNull(proposed_changes.action), eq(proposed_changes.created_by, actor_id)))
    .all();
}

/** A question as the app names it: its own label, or its place in the RFP ("#40") when the RFP gave it none. */
export function answerName(db: Db, requirement_id: string): string {
  const q = db.select({ label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  return q ? (q.label ?? `#${q.ordinal + 1}`) : "an answer";
}

/**
 * Withdraws the answer words a turn proposed that still wait, each rejected as any proposal is, so
 * its event sits under the turn that proposed it (the batch is the turn) and names the turn undone.
 * Ones someone accepted, or on an RFP closed since, stay and are listed. Returns how many it withdrew.
 */
function withdrawProposals(db: Db, actor_id: string, turn_id: string, kept: Kept[]): number {
  let withdrawn = 0;
  for (const p of turnProposals(db, actor_id, [turn_id])) {
    const what = `New words for ${answerName(db, p.target_id)}`;
    if (p.decision === "accepted") kept.push({ what, why: `They were accepted${p.result_version ? ` as version ${p.result_version}` : ""}, so they stay; the earlier words are in the answer's history.` });
    if (p.decision !== "pending") continue;
    const r = decideProposed(db, { change_id: p.proposed_change_id, decision: "rejected", actor_id, note: WITHDRAWN, undoes_turn: turn_id });
    if (r.ok) withdrawn++;
    else kept.push({ what, why: r.code === "rfp_closed" ? CLOSED : r.message });
  }
  return withdrawn;
}

let byName: Map<string, ActionDef> | null = null;
const defOf = (name: string) => (byName ??= new Map(definitions().map((d) => [d.name, d] as const))).get(name);

/** A reverse that can't run: the savepoint rolls back whatever the change's other events did. `alone`: Undo goes on past it. */
class Stays extends Error {
  constructor(
    readonly why: string,
    readonly alone = false,
  ) {
    super(why);
  }
}

/**
 * Whether a background run this turn started is still writing: Draft all pressed on its card (queued,
 * running, or stopped but still finishing the draft in progress, since Stop ends the run between
 * drafts), or another run an act started for the turn, a read of the RFP again or of the library
 * (such runs are charged to their starter and carry the turn). A row whose worker went
 * quiet reads as stopped.
 */
export function stillWriting(db: Db, turn_id: string): "drafting" | "run" | null {
  const live = liveJobs(db, [turn_id]);
  if (live.some((job) => job.kind === "drafting")) return "drafting";
  return live.length ? "run" : null;
}

/** Of these turns, the ones a background run they started is still writing for: `stillWriting` for a page of them at once (Conversations' Delete). */
export function writingTurns(db: Db, turn_ids: readonly string[]): Set<string> {
  return new Set(liveJobs(db, turn_ids).map((job) => job.turn_id));
}

const jobTurn = sql<string>`json_extract(${jobs.payload}, '$.turn_id')`;

/** The unfinished background runs these turns started that are still live. A cancelled drafting run counts until its writer stops. */
function liveJobs(db: Db, turn_ids: readonly string[]) {
  if (!turn_ids.length) return [];
  return db
    .select({ job: jobs, turn_id: jobTurn })
    .from(jobs)
    .where(and(inArray(jobTurn, [...turn_ids]), isNull(jobs.finished_at)))
    .all()
    .filter(({ job }) => isJobLive(withExpiry(job.kind === "drafting" && job.status === "cancelled" ? { ...job, status: "running" } : job)))
    .map(({ job, turn_id }) => ({ kind: job.kind, turn_id }));
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Takes back what one turn changed, as a stack, and reports what came back and what stays. */
export function undoTurn(db: Db, principal: Principal, turn_id: string): Undone {
  const turn = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  if (!turn || turn.actor_id !== principal.actor_id) return refusal("turn_missing");
  if (principal.role !== "writer" && principal.role !== "super_admin") return refusal("role_writer");
  if (turn.status === "running") return refusal("undo_running");
  const writing = stillWriting(db, turn_id);
  if (writing === "drafting") return refusal("undo_drafting");
  if (writing) return refusal("undo_run_going");

  const { turn_id: _turn, marked: _marked, ...person } = principal;
  const by: Principal = { ...person, via: "ask", correlation_id: `undo.${turn_id}` };

  return chargeTo(chargeOf(by), () =>
    db.transaction((tx): Undone => {
      const t = txDb(tx);
      const reversed: string[] = [];
      const kept: Kept[] = [];
      const refresh = new Set<string>();
      let stop: Kept | null = null;
      let older = 0;

      for (const events of openChanges(t, principal.actor_id, turn_id).values()) {
        const what = whatOfChange(events, (id) => answerName(t, id));
        const rfp_id = events[0].rfp_id;
        if (stop) {
          kept.push({ what, why: "Undo stopped at a newer change, so this one stays too." });
          older++;
          continue;
        }
        try {
          if (rfp_id && isClosed(t.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.s)) {
            throw new Stays(CLOSED);
          }
          tx.transaction((sp) => {
            for (const e of events) {
              const done = reverserOf(e)!(txDb(sp), e, { principal: by, undoes_turn: turn_id });
              if (!done.ok) throw new Stays(done.why, done.alone);
            }
          });
          reversed.push(what);
          if (rfp_id) refresh.add(`/rfps/${rfp_id}`);
        } catch (err) {
          if (!(err instanceof Stays)) throw err;
          if (err.alone) {
            kept.push({ what, why: err.why });
            continue;
          }
          stop = { what, why: err.why };
          kept.push(stop);
        }
      }

      // Acts pressed on the turn's cards that can't be undone stay, and say so; they don't stop Undo.
      const pressed = t
        .select()
        .from(proposed_changes)
        .where(and(eq(proposed_changes.batch_id, turn_id), isNotNull(proposed_changes.action), eq(proposed_changes.decision, "accepted"), eq(proposed_changes.decided_by, principal.actor_id)))
        .all();
      for (const card of pressed) {
        if (card.action && defOf(card.action)?.undo === "reversed") continue;
        kept.push({ what: card.preview?.says ?? card.proposed_text, why: "You pressed its card, and it cannot be undone." });
      }

      const dismissed = leaveTurnCards(t, by, turn_id);
      const withdrawn = withdrawProposals(t, principal.actor_id, turn_id, kept);
      if (withdrawn) for (const p of turnProposals(t, principal.actor_id, [turn_id])) if (p.rfp_id) refresh.add(`/rfps/${p.rfp_id}`);
      const report: UndoReport = { reversed, kept, dismissed, withdrawn, undo: undoViews(t, principal, [turn_id])[turn_id] ?? { open: 0, undone: 0 }, refresh: [...refresh] };
      const did = [
        reversed.length ? `Undid ${count(reversed.length, "change")}.` : null,
        withdrawn ? `Withdrew the new words it proposed for ${count(withdrawn, "answer")}.` : null,
        dismissed ? `Dismissed ${count(dismissed, "card")} it left for you.` : null,
      ];
      if (stop) {
        const message = [...did, stop.why, older > 0 ? `Undo stopped there, so ${count(older, "older change")} ${older === 1 ? "stays" : "stay"} too.` : "Undo stopped there.", "Look at it on the page; pressing Undo again will not change it."];
        return { ...refuse("moved_on", message.filter(Boolean).join(" ")), ...report };
      }
      if (!reversed.length && !dismissed && !withdrawn) return { ...refusal(kept.length ? "undo_all_kept" : "undo_nothing_left"), ...report };
      return { ok: true, message: [...did, kept.length ? `${count(kept.length, "change")} ${kept.length === 1 ? "stays" : "stay"}.` : null].filter(Boolean).join(" "), ...report };
    }),
  );
}
