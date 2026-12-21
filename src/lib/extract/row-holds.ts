import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { withoutReversed } from "@/lib/actions/reverse";
import { typeByRule } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import {
  answer_comments,
  answer_outcome_marks,
  department_asks,
  exhibit_ties,
  expert_documents,
  matrix_notes,
  outline_items,
  required_artifacts,
  requirement_gates,
  requirement_links,
  requirements,
  rfp_opportunities,
  sme_questions,
  word_pictures,
  workflow_events,
  writer_words,
} from "@/lib/domain/schema";
import { personDraftWork } from "@/lib/draft/untouched";
import { ROWS_ACTOR } from "@/lib/response/outline";
import { rowsSetOut } from "@/lib/response/outline-ops";
import { checkedRows } from "./checked";
import { placedRows } from "./destinations";
import { personGatedRows } from "./gate-mark";
import { byReread } from "./words-changed";

/**
 * D-603. Which requirement rows Read again keeps: every row a person's work rests on. Two exhaustive maps hold the
 * answer, so a new kind of work cannot be forgotten. Every `requirement.*` event type is in `EVENT_HOLDS` (the
 * compiler refuses a new one until it is there), and every column that names a requirement is in `COLUMN_HOLDS`
 * (row-holds.test.ts reads the schema and refuses a new one until it is there). Each entry either lists the rows
 * it holds or says why it never holds one.
 */

/** `columns` reads the person-set columns of the RFP's rows once for every hold that tests them. */
type Rows = (db: Db, rfp_id: string, columns: () => PersonColumns) => Iterable<string | null | undefined>;
export type Hold = Rows | { never: string };

export type RequirementEvent = Extract<WorkflowEventType, `requirement.${string}`>;

/** Rows a not-undone event of these types names. `system` leaves out Signet's own acts, as the destinations rule does. */
const named =
  (types: readonly RequirementEvent[], who: "anyone" | "not system" = "not system"): Rows =>
  (db, rfp_id) =>
    withoutReversed(
      db
        .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, metadata: workflow_events.metadata, actor_type: typeByRule() })
        .from(workflow_events)
        .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, [...types])))
        .orderBy(asc(workflow_events.sequence))
        .all(),
    )
      .filter((e) => (who === "anyone" || e.actor_type !== "system") && !byReread(e.metadata) && !(e.metadata as { cut_title?: boolean } | null)?.cut_title)
      .map((e) => e.id);

/** D-383. A move's event names its rows in its metadata, not as its object. */
export const movedRows = (db: Db, rfp_id: string): string[] =>
  withoutReversed(
    db
      .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.moved")))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  ).flatMap((e) => {
    const moved = (e.metadata as { moved?: unknown } | null)?.moved;
    return Array.isArray(moved) ? moved.filter((id): id is string => typeof id === "string") : [];
  });

const personColumns = (db: Db, rfp_id: string) =>
  db
    .select({
      requirement_id: requirements.requirement_id,
      proposed_domain_owner_id: requirements.proposed_domain_owner_id,
      expert_set_by: requirements.expert_set_by,
      heading_print: requirements.heading_print,
      question_print: requirements.question_print,
      sheet_mark: requirements.sheet_mark,
      sheet_cost: requirements.sheet_cost,
      status: requirements.status,
    })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all();

type PersonColumns = ReturnType<typeof personColumns>;

const rowsWhere =
  (keep: (r: PersonColumns[number]) => unknown): Rows =>
  (_db, _rfp_id, columns) =>
    columns()
      .filter(keep)
      .map((r) => r.requirement_id);

/** Read again's own rows and Signet's suggestions are remade by the next read; the Read again that made them reads them again. */
const SIGNETS_OWN = { never: "Signet's own act; the next read makes it again." };

// D-427: the read's own title row is not a person's; a re-read that carried Signet's draft (D-521) is not either.
// Signet's acts count here, unlike the other named events: a row Signet set to a question after the read (place-settle)
// is not what the next read makes, so replacing the row would undo it. The read's own adds are cut_title or byReread.
const changedRows = named(["requirement.added", "requirement.edited", "requirement.removed"], "anyone");

export const EVENT_HOLDS: Record<RequirementEvent, Hold> = {
  "requirement.added": changedRows,
  "requirement.edited": changedRows,
  "requirement.removed": changedRows,
  "requirement.moved": movedRows,
  "requirement.owner_assigned": rowsWhere((r) => r.proposed_domain_owner_id),
  "requirement.expert_set": rowsWhere((r) => r.expert_set_by),
  // D-523: a tick is the person's word on these words; an untick gives the row back. Other acts hold the row until Undo.
  "requirement.checked": (db, rfp_id) => checkedRows(db, rfp_id).keys(),
  "requirement.destination_set": placedRows,
  "requirement.heading_print_set": rowsWhere((r) => r.heading_print),
  "requirement.question_print_set": rowsWhere((r) => r.question_print === false),
  "requirement.sheet_mark_set": rowsWhere((r) => r.sheet_mark !== null),
  "requirement.sheet_cost_set": rowsWhere((r) => r.sheet_cost !== null),
  "requirement.matrix_print_set": named(["requirement.matrix_print_set"]),
  "requirement.matrix_comply_set": named(["requirement.matrix_comply_set"]),
  "requirement.options_chosen_set": named(["requirement.options_chosen_set"]),
  "requirement.compliance_confirmed": named(["requirement.compliance_confirmed"]),
  "requirement.matrix_link_confirmed": { never: "The link's own rows hold both ends (requirement_links in COLUMN_HOLDS)." },
  "requirement.matrix_link_removed": { never: "The link's own rows hold both ends (requirement_links in COLUMN_HOLDS)." },
  "requirement.text_confirmed": { never: "A words check is kept by its passages, so it outlives the row." },
  "requirement.reworded_unlinked": { never: "Kept by the two answers' ids, not the row." },
  "requirement.compliance_reopened": SIGNETS_OWN,
  "requirement.compliance_suggested": SIGNETS_OWN,
};

/**
 * Who sets each column of a requirement row: the read (a person's change to it is a `requirement.edited` event), or a
 * person through the event named, which `EVENT_HOLDS` turns into a held row, or several acts, listed by their rows.
 */
export const REQUIREMENT_FIELDS: Record<keyof typeof requirements.$inferSelect, "read" | RequirementEvent | Rows> = {
  requirement_id: "read",
  rfp_id: "read",
  parent_requirement_id: "read",
  ordinal: "read",
  requirement_text: "read",
  normalized_requirement: "read",
  category: "read",
  kind: "read",
  heading_level: "read",
  heading_level_by: "requirement.edited",
  heading_level_at: "requirement.edited",
  mandatory_level: "read",
  response_type: "read",
  character_limit: "read",
  page_limit: "read",
  evaluation_weight: "read",
  source_label: "read",
  answer_slot: "read",
  destination: "requirement.destination_set",
  destination_by: "requirement.destination_set",
  destination_at: "requirement.destination_set",
  place_read: "read",
  heading_print: "requirement.heading_print_set",
  proposed_domain_owner_id: "requirement.owner_assigned",
  expert_person_id: "requirement.expert_set",
  expert_department_id: "requirement.expert_set",
  expert_set_by: "requirement.expert_set",
  expert_set_at: "requirement.expert_set",
  // Review and drafting acts move it on from "unreviewed"; each is a person's or follows one.
  status: rowsWhere((r) => r.status !== "unreviewed"),
  source_reference_ids: "read",
  ai_run_id: "read",
  passage_ids: "read",
  second_read_kind: "read",
  matrix_print: "requirement.matrix_print_set",
  question_print: "requirement.question_print_set",
  matrix_comply: "requirement.matrix_comply_set",
  options_chosen: "requirement.options_chosen_set",
  sheet_mark: "requirement.sheet_mark_set",
  sheet_mark_by: "requirement.sheet_mark_set",
  sheet_mark_at: "requirement.sheet_mark_set",
  sheet_mark_suggested: "read",
  sheet_cost: "requirement.sheet_cost_set",
  sheet_cost_by: "requirement.sheet_cost_set",
  sheet_cost_at: "requirement.sheet_cost_set",
  created_at: "read",
};

const gates = (db: Db, rfp_id: string) =>
  db
    .select({ requirement_id: requirement_gates.requirement_id, final_disposition: requirement_gates.final_disposition, decided_by: requirement_gates.decided_by, choices: requirement_gates.choice_requirement_ids })
    .from(requirement_gates)
    .where(eq(requirement_gates.rfp_id, rfp_id))
    .all();
const links = (db: Db, rfp_id: string) => db.select({ a: requirement_links.requirement_id, b: requirement_links.answered_by_requirement_id }).from(requirement_links).where(eq(requirement_links.rfp_id, rfp_id)).all();
const sent = (db: Db, rfp_id: string) => db.select({ heading: expert_documents.heading_requirement_id, covered: expert_documents.covered_requirement_ids }).from(expert_documents).where(eq(expert_documents.rfp_id, rfp_id)).all();

/**
 * Every column outside `requirements` with "requirement" in its name, and every JSON key that holds a requirement id,
 * as `table.column` (a JSON key follows a dot). The columns of a requirement row itself are in `REQUIREMENT_FIELDS`.
 */
export const COLUMN_HOLDS: Record<string, Hold> = {
  "package_items.requirements_source": { never: "Says which files are read for requirements, not a row." },
  "requirement_reads.requirement_read_id": { never: "A read's own id, not a row." },
  "requirement_confirmations.requirement_confirmation_id": { never: "A confirmation's own id, not a row." },
  "requirement_confirmations.requirement_read_id": { never: "Names a read, not a row." },
  "retrieval_snapshots.requirement_id": { never: "A frozen retrieval set; a new row drafts from a new one." },
  "buyer_questions.requirement_id": { never: "Read again lets go of the row and keeps the question (rereadRequirements)." },
  "department_asks.requirement_id": (db, rfp_id) => db.select({ id: department_asks.requirement_id }).from(department_asks).where(eq(department_asks.rfp_id, rfp_id)).all().map((r) => r.id),
  "rfp_opportunities.matrix_after_requirement_id": (db, rfp_id) => db.select({ id: rfp_opportunities.matrix_after_requirement_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).all().map((r) => r.id),
  "requirement_links.requirement_id": (db, rfp_id) => links(db, rfp_id).flatMap((l) => [l.a, l.b]),
  "requirement_links.answered_by_requirement_id": { never: "Held with its other end (requirement_links.requirement_id)." },
  "outline_items.requirement_id": rowsSetOut,
  // A grid's covered rows, once a person set the item out.
  "outline_items.covers": (db, rfp_id) =>
    db
      .select({ covers: outline_items.covers, made: outline_items.created_by, by: outline_items.updated_by })
      .from(outline_items)
      .where(eq(outline_items.rfp_id, rfp_id))
      .all()
      .flatMap((i) => (i.made !== ROWS_ACTOR || i.by !== ROWS_ACTOR ? (i.covers ?? []) : [])),
  "matrix_notes.requirement_id": (db, rfp_id) => db.select({ id: matrix_notes.requirement_id }).from(matrix_notes).where(eq(matrix_notes.rfp_id, rfp_id)).all().map((r) => r.id),
  "answer_comments.requirement_id": (db, rfp_id) => db.select({ id: answer_comments.requirement_id }).from(answer_comments).where(eq(answer_comments.rfp_id, rfp_id)).all().map((r) => r.id),
  // A gate holds its row once decided or once a person made it or chose its department (D-209, D-584), and with it
  // every row of a "Select one" group a person made one gate (D-402).
  "requirement_gates.requirement_id": (db, rfp_id) => [
    ...gates(db, rfp_id)
      .filter((g) => g.final_disposition !== "unresolved" || !!g.decided_by)
      .flatMap((g) => [g.requirement_id, ...(g.choices ?? [])]),
    ...personGatedRows(db, rfp_id),
  ],
  "requirement_gates.choice_requirement_ids": { never: "Held with its gate (requirement_gates.requirement_id)." },
  "response_items.requirement_id": personDraftWork,
  // D-591: a writer's own words for a question are their work; while not taken back, they keep the row.
  "writer_words.requirement_id": (db, rfp_id) => db.select({ id: writer_words.requirement_id }).from(writer_words).where(and(eq(writer_words.rfp_id, rfp_id), isNull(writer_words.taken_back_at))).all().map((r) => r.id),
  "sme_questions.requirement_id": (db, rfp_id) => db.select({ id: sme_questions.requirement_id }).from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all().map((r) => r.id),
  "expert_documents.heading_requirement_id": (db, rfp_id) => sent(db, rfp_id).flatMap((d) => [d.heading, ...(d.covered ?? [])]),
  "expert_documents.covered_requirement_ids": { never: "Held with its heading (expert_documents.heading_requirement_id)." },
  "required_artifacts.form_place.requirement_id": (db, rfp_id) => db.select({ place: required_artifacts.form_place }).from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all().map((r) => r.place?.requirement_id),
  "answer_outcome_marks.requirement_id": (db, rfp_id) => db.select({ id: answer_outcome_marks.requirement_id }).from(answer_outcome_marks).where(eq(answer_outcome_marks.rfp_id, rfp_id)).all().map((r) => r.id),
  // A tie a person or Undo took back no longer holds the row.
  "exhibit_ties.requirement_id": (db, rfp_id) => db.select({ id: exhibit_ties.requirement_id }).from(exhibit_ties).where(and(eq(exhibit_ties.rfp_id, rfp_id), isNull(exhibit_ties.untied_at))).all().map((r) => r.id),
  "word_pictures.requirement_id": (db, rfp_id) => db.select({ id: word_pictures.requirement_id }).from(word_pictures).where(eq(word_pictures.rfp_id, rfp_id)).all().map((r) => r.id),
};

/** The rows Read again leaves alone. */
export function heldRows(db: Db, rfp_id: string): Set<string> {
  const held = new Set<string>();
  const run = new Set<Rows>();
  let read: PersonColumns | null = null;
  const columns = () => (read ??= personColumns(db, rfp_id));
  for (const hold of [...Object.values(EVENT_HOLDS), ...Object.values(COLUMN_HOLDS), ...Object.values(REQUIREMENT_FIELDS)]) {
    if (typeof hold !== "function" || run.has(hold)) continue;
    run.add(hold);
    for (const id of hold(db, rfp_id, columns)) if (id) held.add(id);
  }
  return held;
}
