import { putBackQuestions } from "./withdrawn-questions";
import { releaseRows, rowSetOut } from "@/lib/response/outline-ops";
import { and, desc, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { putBackSetAside } from "@/lib/draft/untouched";
import { putBackGateWithRow } from "./row-gate";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { alreadyReversed, reverses, UNDID, type Reversal, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { txDb } from "@/lib/domain/tx";
import type { WorkflowEventType } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import type { Principal } from "@/lib/actions/principal";
import { answer_comments, department_asks, answer_outcome_marks, expert_documents, matrix_notes, required_artifacts, requirement_gates, requirement_links, requirements, response_items, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { provisionOf, providedState, type ProvidedState } from "@/lib/library/artifacts";
import { DETAIL_FIELDS } from "./details";
import { reverseMoved } from "./move";
import { changesOf, renamedLine, renamedRows, unplace } from "./place";
import { REMOVED_STATUS } from "./outline";
import { normalize } from "./requirements";
import { rowName } from "./row-name";

/**
 * The reverse of each Requirements edit, for Undo this turn (`@/lib/actions/reverse`).
 * A row edited in place goes back by the same kind of event, before and after swapped; a row added
 * comes off as removed, and one removed goes back as added, as the plan's do (`decide/plan-undo.ts`).
 * A form's provided state goes back to what its event says it was, with the words of the provided
 * event that stood before it, so the pack's people and the library file read as they did.
 */

type Requirement = typeof requirements.$inferSelect;
type Form = typeof required_artifacts.$inferSelect;

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;

/** D-585: a requirement as the page names it. Read only when an undo says no, so a batch that goes back names nothing. */
// A row deleted since is named by the label the event kept, as the other Undo paths do.
const named = (db: Db, r: Pick<Requirement, "requirement_id" | "source_label"> | undefined) => (r && (rowName(db, r.requirement_id) ?? r.source_label)) || "That requirement";
const formNamed = (e: WorkflowEventRow, a?: Pick<Form, "name">) => `“${a?.name ?? (typeof meta(e).artifact === "string" ? meta(e).artifact : "That form")}”`;

const stays = (name: string): Reversal => ({ ok: false, why: `${name} has changed since, so it stays as it is now.` });
const gone = (name: string): Reversal => ({ ok: false, why: `${name} is no longer on the list, so there is nothing to put back.` });
const unread = (name: string): Reversal => ({ ok: false, why: `The record does not say what ${name} was before, so it stays as it is now.` });

const requirementRow = (db: Db, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get();
const formRow = (db: Db, id: string) => db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get();

/** Work that hangs off a requirement, so taking the row away would leave it pointing at nothing. */
function workOn(db: Db, id: string): boolean {
  const any = (rows: unknown[]) => rows.length > 0;
  return (
    any(db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: sme_questions.sme_question_id }).from(sme_questions).where(eq(sme_questions.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: department_asks.department_ask_id }).from(department_asks).where(eq(department_asks.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: answer_comments.comment_id }).from(answer_comments).where(eq(answer_comments.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: requirement_gates.gate_id }).from(requirement_gates).where(eq(requirement_gates.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: matrix_notes.note_id }).from(matrix_notes).where(eq(matrix_notes.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: requirement_links.link_id }).from(requirement_links).where(or(eq(requirement_links.requirement_id, id), eq(requirement_links.answered_by_requirement_id, id))).limit(1).all()) ||
    any(db.select({ id: answer_outcome_marks.requirement_id }).from(answer_outcome_marks).where(eq(answer_outcome_marks.requirement_id, id)).limit(1).all()) ||
    any(db.select({ id: requirements.requirement_id }).from(requirements).where(eq(requirements.parent_requirement_id, id)).limit(1).all()) ||
    // D-573: an outline item a person or Signet set out on the row.
    rowSetOut(db, id)
  );
}

/**
 * A row Ask added comes off while it is still exactly the row that went on and nothing hangs off it.
 * Rows it moved down to make room move back up.
 */
const reverseAdded: Reverser = (db, e, by) => {
  const m = meta(e);
  const id = e.related_object_id ?? "";
  const added = m.row as Requirement | undefined;
  const row = requirementRow(db, id);
  if (!row) return gone(named(db, added));
  if (m.restored === true) return removeAgain(db, e, by, row);
  if (!added) return unread(named(db, row));
  if (canonical(row) !== canonical(added)) return stays(named(db, row));
  if (workOn(db, id)) return { ok: false, why: `${named(db, row)} has work on it now, so it stays.` };
  releaseRows(db, [id]);
  db.delete(requirements).where(eq(requirements.requirement_id, id)).run();
  // D-349: a row added from a passage wrote its own page link, which goes with it.
  if (m.from_flagged_passage === true && row.source_reference_ids.length) db.delete(source_references).where(inArray(source_references.source_reference_id, row.source_reference_ids)).run();
  // D-429: the rows it moved down to make room go back to their numbers, those not moved again since.
  const placed = changesOf(m.ordinals);
  const ordinals = placed ? unplace(db, row.rfp_id, placed) : undefined;
  // An add from before D-429 moved every later row down one place from `shifted_from`.
  const from = !placed && typeof m.shifted_from === "number" ? m.shifted_from : null;
  if (from !== null) db.update(requirements).set({ ordinal: sql`${requirements.ordinal} - 1` }).where(and(eq(requirements.rfp_id, row.rfp_id), gt(requirements.ordinal, from))).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.removed",
    previous_state: row.kind,
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: id,
    metadata: { text: row.requirement_text, label: row.source_label, kind: row.kind, heading_level: row.heading_level, status: row.status, row, ...(ordinals ? { ordinals } : { shifted_from: from }), ...reverses(e, by) },
  });
  return { ok: true };
};

/**
 * D-352. A row put back comes off the list again, as Remove takes it off, while it still reads as it came back
 * and nobody has worked on it since.
 */
function removeAgain(db: Db, e: WorkflowEventRow, by: Parameters<Reverser>[2], row: Requirement): Reversal {
  const m = meta(e);
  if (row.status === REMOVED_STATUS) return gone(named(db, row));
  if (row.kind !== m.kind || row.status !== m.status || (row.heading_level ?? null) !== (m.heading_level ?? null)) return stays(named(db, row));
  if (workOn(db, row.requirement_id)) return { ok: false, why: `${named(db, row)} has work on it now, so it stays.` };
  db.update(requirements).set({ kind: "boilerplate", heading_level: null, status: REMOVED_STATUS }).where(eq(requirements.requirement_id, row.requirement_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.removed",
    previous_state: row.kind,
    new_state: REMOVED_STATUS,
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: row.requirement_id,
    metadata: { text: row.requirement_text, label: row.source_label, kind: row.kind, heading_level: row.heading_level, status: row.status, ...reverses(e, by) },
  });
  return { ok: true };
}

/** The fields an edit, a change of kind or a join changes in place. */
const EDITED = ["requirement_text", "normalized_requirement", "source_label", "parent_requirement_id", "mandatory_level", "kind", "heading_level", "heading_level_by", "heading_level_at", "source_reference_ids", "passage_ids", "second_read_kind", "heading_print", ...DETAIL_FIELDS] as const;

/** An edit goes back by an edit, before and after swapped, while every field it changed still holds what it left. */
const reverseEdited: Reverser = (db, e, by) => {
  const m = meta(e);
  const id = e.related_object_id ?? "";
  const row = requirementRow(db, id);
  if (!row || row.status === REMOVED_STATUS) return gone(named(db, row));
  const before = m.before as Record<string, unknown> | undefined;
  const after = m.after as Record<string, unknown> | undefined;
  if (!before || !after) return unread(named(db, row));
  const fields = EDITED.filter((f) => Object.hasOwn(after, f));
  if (!fields.length || fields.some((f) => !Object.hasOwn(before, f))) return unread(named(db, row));
  if (fields.some((f) => canonical(row[f] ?? null) !== canonical(after[f] ?? null))) return stays(named(db, row));
  // A question with a draft or an expert question stays a question, as the edit itself refuses (`./edit`).
  if (row.kind === "question" && before.kind !== "question" && workOn(db, id)) return { ok: false, why: `${named(db, row)} has work on it now, so it stays a question.` };
  const back = Object.fromEntries(fields.map((f) => [f, before[f] ?? null])) as Partial<Requirement>;
  db.update(requirements).set(back).where(eq(requirements.requirement_id, id)).run();
  // D-521: Signet's draft a retype set aside comes back when the row is a question again.
  if (back.kind === "question") putBackSetAside(db, id, { principal: by.principal, correlation_id: e.correlation_id });
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.edited",
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: id,
    metadata: {
      changed: Array.isArray(m.changed) ? m.changed : fields,
      before: Object.fromEntries(fields.map((f) => [f, row[f] ?? null])),
      after: back,
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

/** A row Ask removed comes back with the kind, level and status it had, while it is still removed. */
const reverseRemoved: Reverser = (db, e, by) => bringBack(db, e, by, reverses(e, by));

/**
 * A removed row back as its removal recorded it. `link` ties the new event to the removal: Undo's `reverses`,
 * which cancels the pair in the record, or Put back's `put_back_of` (D-352), which leaves the removal standing,
 * so a row a person removed and put back still reads as touched to a read again.
 */
function bringBack(db: Db, e: WorkflowEventRow, by: Pick<Reversing, "principal" | "reason">, link: Record<string, unknown>): Reversal {
  const m = meta(e);
  const id = e.related_object_id ?? "";
  const row = requirementRow(db, id);
  if (!row) return gone(named(db, row));
  if (row.status !== REMOVED_STATUS || row.kind !== "boilerplate" || row.heading_level !== null) return stays(named(db, row));
  if (typeof m.kind !== "string" || typeof m.status !== "string" || !Object.hasOwn(m, "heading_level")) return unread(named(db, row));
  const back = { kind: m.kind as Requirement["kind"], status: m.status as Requirement["status"], heading_level: (m.heading_level ?? null) as Requirement["heading_level"] };
  db.update(requirements).set(back).where(eq(requirements.requirement_id, id)).run();
  // D-521: Signet's draft the removal set aside comes back with the row.
  putBackSetAside(db, id, { principal: by.principal, correlation_id: e.correlation_id });
  // D-545: and the gate decision and department items the removal settled.
  putBackGateWithRow(db, e, by.principal.actor_id);
  // D-564: and an expert request a heading join moved to the kept heading names this heading again.
  const sections = Array.isArray(m.sections_moved) ? m.sections_moved.filter((x): x is string => typeof x === "string") : [];
  const movedTo = typeof m.sections_to === "string" ? m.sections_to : m.joined_into;
  if (sections.length && typeof movedTo === "string")
    db.update(expert_documents).set({ heading_requirement_id: id }).where(and(inArray(expert_documents.expert_document_id, sections), eq(expert_documents.heading_requirement_id, movedTo))).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.added",
    previous_state: REMOVED_STATUS,
    new_state: back.kind,
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: id,
    metadata: { text: row.requirement_text, label: row.source_label, mandatory_level: row.mandatory_level, ...back, restored: true, ...link },
  });
  return { ok: true };
}

/** A form Ask added comes off the list while it is still exactly the row that went on. */
const reverseFormAdded: Reverser = (db, e, by) => {
  const id = e.related_object_id ?? "";
  const added = meta(e).row as Form | undefined;
  const a = formRow(db, id);
  if (!a) return gone(formNamed(e));
  if (!added) return unread(formNamed(e, a));
  if (canonical(a) !== canonical(added)) return stays(formNamed(e, a));
  db.delete(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "required_artifact.removed",
    reason: UNDID,
    related_object_type: "required_artifact",
    related_object_id: id,
    metadata: { artifact: a.name, ai_run_id: a.ai_run_id, source_reference_ids: a.source_reference_ids, row: a, ...reverses(e, by) },
  });
  return { ok: true };
};

/** A form Ask took off the list goes back as it was, id and all, while nothing of its name took its place. */
const reverseFormRemoved: Reverser = (db, e, by) => {
  const row = meta(e).row as Form | undefined;
  if (!row || row.required_artifact_id !== e.related_object_id) return unread(formNamed(e));
  if (formRow(db, row.required_artifact_id)) return { ok: false, why: `${formNamed(e, row)} is on the list again already.` };
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, row.rfp_id)).get()) return gone(formNamed(e, row));
  const same = db.select({ name: required_artifacts.name }).from(required_artifacts).where(eq(required_artifacts.rfp_id, row.rfp_id)).all();
  if (same.some((a) => normalize(a.name) === normalize(row.name))) return { ok: false, why: `${formNamed(e, row)} is on the list again already.` };
  db.insert(required_artifacts).values(row).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "required_artifact.added",
    reason: UNDID,
    related_object_type: "required_artifact",
    related_object_id: row.required_artifact_id,
    metadata: { artifact: row.name, row, ...reverses(e, by) },
  });
  return { ok: true };
};

/** What an act's charge and Undo add to an event's metadata, left off when a provided event's own words are written again. */
const NOT_WORDS = new Set(["via", "turn_id", "marked", "call", "reverses", "reverses_type", "undoes_turn", "before", "after"]);

/**
 * A form's provided state goes back to what the event says it was, while the form still holds what
 * the event left. Provided again, it carries the words of the provided event that stood before:
 * the library file, or the people whose files went in.
 */
const reverseProvision: Reverser = (db, e, by) => {
  const m = meta(e);
  const id = e.related_object_id ?? "";
  const a = formRow(db, id);
  if (!a) return gone(formNamed(e));
  const before = m.before as ProvidedState | undefined;
  const after = m.after as ProvidedState | undefined;
  if (!before || !after) return unread(formNamed(e, a));
  // An event written before D-401 has no exhibit_id in its states: the form had none then.
  if (canonical(providedState(a)) !== canonical(providedState(after))) return stays(formNamed(e, a));
  db.update(required_artifacts).set(providedState(before)).where(eq(required_artifacts.required_artifact_id, id)).run();
  const common = { rfp_id: e.rfp_id, reason: by.reason ?? UNDID, related_object_type: "required_artifact", related_object_id: id } as const;
  if (!before.provided) {
    appendEvent(db, by.principal, {
      ...common,
      event_type: "required_artifact.cleared",
      previous_state: "provided",
      new_state: "not_provided",
      metadata: { artifact: a.name, content_item_id: after.content_item_id, before: after, after: before, ...reverses(e, by) },
    });
    return { ok: true };
  }
  const prior = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, id), eq(workflow_events.event_type, "required_artifact.provided"), lt(workflow_events.sequence, e.sequence)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const was = prior ? meta(prior) : {};
  const words = Object.fromEntries(Object.entries(was).filter(([k]) => !NOT_WORDS.has(k)));
  appendEvent(db, by.principal, {
    ...common,
    event_type: "required_artifact.provided",
    previous_state: after.provided ? "provided" : "not_provided",
    new_state: "provided",
    metadata: { ...words, artifact: a.name, source: provisionOf(was) ?? (before.content_item_id ? "library" : "outside_library"), before: after, after: before, ...reverses(e, by) },
  });
  return { ok: true };
};

/**
 * A person's word that a form is provided outside the library is theirs to take back on its page: the
 * act is confirm-class (fork 2), so a mark pressed on a turn's card is never Undo this turn's. So is
 * an expert's copy put in for a form (D-401): the person chose the form.
 */
reverseProvision.takes = (e) => provisionOf(e.metadata) !== "outside_library" && provisionOf(e.metadata) !== "expert_file";

/** Each Requirements event Undo this turn can reverse, by type: what the Requirements acts Ask runs write. */
export const REQUIREMENT_REVERSERS = {
  "requirement.added": reverseAdded,
  "requirement.edited": reverseEdited,
  "requirement.removed": reverseRemoved,
  "requirement.moved": reverseMoved,
  "required_artifact.added": reverseFormAdded,
  "required_artifact.removed": reverseFormRemoved,
  "required_artifact.provided": reverseProvision,
  "required_artifact.cleared": reverseProvision,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;

/** The reason a split taken back on the page carries, which Activity shows beside it. */
export const UNSPLIT = "Undo on Requirements put this back as one row.";

/**
 * D-262. A split taken back from its toast: the row added comes off and the kept row gets its words
 * back, by the same reversers Undo this turn uses, both or neither. Each refuses, in a sentence, once
 * someone has worked on its row since.
 */
export function unsplitRow(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const added = events.find((e) => e.event_type === "requirement.added" && typeof meta(e).split_from === "string");
  const edited = events.find((e) => e.event_type === "requirement.edited" && typeof meta(e).split_into === "string");
  if (!added || !edited) return { ok: false, message: "There is no split to undo." };
  if (alreadyReversed(db, input.rfp_id, added.event_id)) return { ok: false, message: "That split is already undone." };
  const by = { principal, undoes_turn: input.batch, reason: UNSPLIT };
  // A reverse that stays throws, so the transaction takes back the one that ran before it.
  class Stays extends Error {}
  try {
    db.transaction((tx) => {
      for (const e of [added, edited]) {
        const done = REQUIREMENT_REVERSERS[e.event_type as "requirement.added" | "requirement.edited"](txDb(tx), e, by);
        if (!done.ok) throw new Stays(done.why);
      }
    });
  } catch (err) {
    if (err instanceof Stays) return { ok: false, message: err.message };
    throw err;
  }
  const back = renamedLine(renamedRows(db, changesOf(meta(added).ordinals) ?? [], [edited.related_object_id ?? ""]), true);
  return { ok: true, message: `${named(db, requirementRow(db, edited.related_object_id ?? ""))} is one row again.${back}` };
}

/** The reason a join taken back on the page carries, which Activity shows beside it. */
export const UNJOINED = "Undo on Requirements put these back as separate rows.";

/**
 * D-282. A join taken back from its toast: each joined row comes back and the kept row gets its words
 * back, by the reversers Undo this turn uses, all or none. Each refuses, in a sentence, once someone
 * has worked on its row since.
 */
export function unjoinRows(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const edited = events.find((e) => e.event_type === "requirement.edited" && Array.isArray(meta(e).joined));
  const removed = events.filter((e) => e.event_type === "requirement.removed" && typeof meta(e).joined_into === "string");
  // D-564: rows a heading join tied to the kept heading are tied back.
  const retied = events.filter((e) => e.event_type === "requirement.edited" && typeof meta(e).joined_with === "string");
  if (!edited || !removed.length) return { ok: false, message: "There is no join to undo." };
  if (alreadyReversed(db, input.rfp_id, edited.event_id)) return { ok: false, message: "That join is already undone." };
  const by = { principal, undoes_turn: input.batch, reason: UNJOINED };
  // A reverse that stays throws, so the transaction takes back the ones that ran before it.
  class Stays extends Error {}
  try {
    db.transaction((tx) => {
      for (const e of [edited, ...removed, ...retied]) {
        const done = REQUIREMENT_REVERSERS[e.event_type as "requirement.edited" | "requirement.removed"](txDb(tx), e, by);
        if (!done.ok) throw new Stays(done.why);
      }
    });
  } catch (err) {
    if (err instanceof Stays) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, message: `${named(db, requirementRow(db, edited.related_object_id ?? ""))} and the ${removed.length === 1 ? "row" : `${removed.length} rows`} joined into it are separate again.` };
}

/** The reason kinds taken back on a page carry, which Activity shows beside them. */
export const UNMARKED = "Undo put these rows back as they were.";

/**
 * Upload-to-draft P2: a press of Mark as (one row or a whole group of unsure rows on Start) taken back from its Undo. Every
 * row the press changed gets its kind back, and a row the two reads differed on is unsure again, by the reversers Undo
 * this turn uses, all or none. It refuses, in a sentence, once someone has worked on one of the rows since. All or none, not
 * Undo this turn's keep-the-rest: one press is one change to the person, so it comes back whole or stays whole.
 */
export function unmarkKinds(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .filter((e) => e.event_type === "requirement.edited" && Array.isArray(meta(e).changed) && (meta(e).changed as unknown[]).includes("kind"));
  if (!events.length) return { ok: false, message: "There is no change of kind to undo." };
  if (events.some((e) => alreadyReversed(db, input.rfp_id, e.event_id))) return { ok: false, message: "That change is already undone." };
  const by = { principal, undoes_turn: input.batch, reason: UNMARKED };
  // A reverse that stays throws, so the transaction takes back the ones that ran before it.
  class Stays extends Error {}
  try {
    db.transaction((tx) => {
      for (const e of events) {
        const done = REQUIREMENT_REVERSERS["requirement.edited"](txDb(tx), e, by);
        if (!done.ok) throw new Stays(done.why);
      }
    });
  } catch (err) {
    if (err instanceof Stays) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, message: events.length === 1 ? "Put back as it was." : `Put ${events.length} rows back as they were.` };
}

/** The reason a row put back carries, which Activity shows beside it. */
export const PUT_BACK = "Put back on Requirements.";

/** The removal a removed row would be put back from: its latest, while nothing has put it back since. */
export function lastRemoval(db: Db, rfp_id: string, requirement_id: string): WorkflowEventRow | null {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.related_object_id, requirement_id), eq(workflow_events.event_type, "requirement.removed")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return (e as WorkflowEventRow | undefined) ?? null;
}

/**
 * D-352. Why a row cannot be put back, or the removal it goes back from. Put back and its card's preview both
 * ask here, so the two never say different things.
 */
export function putBackCheck(db: Db, rfp_id: string, requirement_id: string): { ok: false; why: string } | { ok: true; row: Requirement; removal: WorkflowEventRow } {
  const row = requirementRow(db, requirement_id);
  if (!row || row.rfp_id !== rfp_id) return { ok: false, why: "That row is gone. Reload the page." };
  if (row.status !== REMOVED_STATUS) return { ok: false, why: `${named(db, row)} is on the list already.` };
  const e = lastRemoval(db, rfp_id, row.requirement_id);
  if (!e || typeof meta(e).kind !== "string") return { ok: false, why: `The record does not say how ${named(db, row)} was removed, so it cannot be put back.` };
  const into = meta(e).joined_into;
  if (typeof into === "string") {
    const host = named(db, requirementRow(db, into));
    return { ok: false, why: `Its words are in ${host} now, since it was joined into it. Undo that join, or use Split on ${host}.` };
  }
  const key = normalize(row.requirement_text);
  const live = db.select({ text: requirements.requirement_text }).from(requirements).where(and(eq(requirements.rfp_id, rfp_id), ne(requirements.status, REMOVED_STATUS))).all();
  if (live.some((r) => normalize(r.text) === key)) return { ok: false, why: "A row with the same words is already on the list." };
  return { ok: true, row, removal: e };
}

/**
 * D-352 (Joana, State of Minnesota). A row removed from the list goes back as it was: its kind, its level, its
 * place and its passages. A row joined into another is refused, since its words are already in that row. The
 * event names the removal it puts back (`put_back_of`) and does not reverse it, so the removal stays in the
 * record: Undo of the Put back then takes back only the Put back.
 */
export function putBackRow(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string }, reason: string = PUT_BACK): { ok: boolean; message: string; requirement_id?: string } {
  const c = putBackCheck(db, input.rfp_id, input.requirement_id);
  if (!c.ok) return { ok: false, message: c.why };
  const { row, removal } = c;
  const done = bringBack(db, removal, { principal, reason }, { put_back_of: removal.event_id });
  if (!done.ok) return { ok: false, message: done.why };
  // D-524: a row Remove from the list removed comes back with the expert questions it withdrew.
  putBackQuestions(db, { principal, reason }, removal);
  const words = row.requirement_text.length > 60 ? `${row.requirement_text.slice(0, 60).replace(/\s+\S*$/, "")}…` : row.requirement_text;
  return { ok: true, message: `Put back: ${words}`, requirement_id: row.requirement_id };
}
