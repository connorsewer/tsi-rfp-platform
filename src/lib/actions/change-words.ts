import type { WorkflowEventRow } from "@/lib/domain/events";
import { provisionOf } from "@/lib/library/artifacts";
import { label } from "@/lib/rfp/labels";
import { sectionName } from "@/lib/write/section-name";

/**
 * What one recorded change did, in a few words, for the list an Undo shows: Ask's Undo this turn and
 * an agent's undo_call read the same lines (D-568).
 */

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
    case "requirement.checked":
      return e.new_state === "checked" ? `Checked ${row}` : `Took the check off ${row}`;
    case "requirement.expert_set":
      return e.new_state === "none" ? `Said ${row} needs no expert` : e.new_state ? `Chose the expert for ${row}` : `Cleared the expert of ${row}`;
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
    case "drafting.speed_set":
      return e.new_state === "full" ? "Set answers on this RFP to Full" : e.new_state === "standard" ? "Set answers on this RFP to Standard" : "Put the drafting speed back to the deal owner's";
    case "library.sent_bid_skipped":
      return `Skipped ${quoted(m.rfp_name)} in Sent bids to add`;
    case "library.sent_bid_put_back":
      return `Put ${quoted(m.rfp_name)} back in Sent bids to add`;
    case "package.missing_handled":
      return `Marked ${quoted(m.item)} handled`;
    case "package.missing_reopened":
      return `Put ${quoted(m.item)} back on the Suspected missing list`;
    case "package_item.corrected":
      return `Corrected ${quoted(m.original_filename)}`;
    case "package_item.removed":
      return `Removed ${quoted(m.original_filename)} from the files`;
    case "package_item.restored":
      return `Put ${quoted(m.original_filename)} back in the files`;
    case "rfp.details_edited": {
      const after = Object.keys((m.after ?? {}) as object);
      if (after.length === 1 && after[0] === "submission_method") return "Said how the RFP is submitted";
      // D-583: the type alone, as the Cover on Draft › Proposal sets it.
      if (after.length === 1 && after[0] === "rfx_type") return "Set the RFP type";
      return "Changed the RFP's details";
    }
    case "rfp.next_step_set":
      return e.new_state && (m.after as { next_action_set?: unknown } | undefined)?.next_action_set ? `Set the next step to ${quoted(e.new_state)}` : "Took the next step off";
    case "proposal.settings_saved":
      return "Saved the branded proposal's details";
    case "response.format_set":
      if (m.by === "signet" && m.cleared === true) return "Took back the document format from a replaced file";
      return m.by === "signet" ? "Set the document format from the RFP" : "Set the document format";
    case "fact.details_set":
      return `Changed the name or unit of ${quoted((m.before as { label?: unknown } | undefined)?.label ?? m.label)}`;
    case "fact.source_set":
      return `Set where ${quoted(m.label)} comes from`;
    case "fact.owner_set":
      // D-640: a change of the valid-through day alone says so, not "Set the expert".
      if ("valid_through" in m && m.valid_through !== m.previous_valid_through && m.owner_id === m.previous_owner_id) return m.valid_through ? `Set the valid-through day of ${quoted(m.label)}` : `Cleared the valid-through day of ${quoted(m.label)}`;
      return m.owner_id ? `Set the expert on ${quoted(m.label)}` : `Cleared the expert on ${quoted(m.label)}`;
    case "fact.writer_set":
      return m.writer_id ? `Set the writer on ${quoted(m.label)}` : `Cleared the writer on ${quoted(m.label)}`;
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
      return m.owner_id ? `Set the expert on ${t}` : `Cleared the expert on ${t}`;
    case "content.writer_assigned":
      return m.writer_id ? `Set the writer on ${t}` : `Cleared the writer on ${t}`;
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
export function whatOfChange(events: readonly WorkflowEventRow[], answer: (requirement_id: string) => string): string {
  const [first, ...rest] = [...events].reverse();
  const head = whatOf(first, answer);
  const also = collapseRepeatedChanges(head, rest.map((e) => alsoOf(e, answer)));
  if (!also.length) return head;
  return `${head}${also.length > 1 ? `, ${also.slice(0, -1).join(", ")}` : ""} and ${also.at(-1)}`;
}

/** The same thing done twice reads once: two saves of the proposal's details are "Saved the branded proposal's details". */
const collapseRepeatedChanges = (head: string, also: readonly string[]) => [...new Set(also)].filter((a) => a !== head.replace(/^./, (c) => c.toLowerCase()));
