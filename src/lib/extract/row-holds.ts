import { and, asc, eq, inArray } from "drizzle-orm";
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
  required_artifacts,
  requirement_gates,
  requirement_links,
  requirements,
  rfp_opportunities,
  sme_questions,
  word_pictures,
  workflow_events,
} from "@/lib/domain/schema";
import { personDraftWork } from "@/lib/draft/untouched";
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

type Rows = (db: Db, rfp_id: string) => Iterable<string | null | undefined>;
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

const rowsWhere =
  (keep: (r: ReturnType<typeof personColumns>[number]) => unknown): Rows =>
  (db, rfp_id) =>
    personColumns(db, rfp_id)
      .filter(keep)
      .map((r) => r.requirement_id);

/** Read again's own rows and Signet's suggestions are remade by the next read; the Read again that made them reads them again. */
const SIGNETS_OWN = { never: "Signet's own act; the next read makes it again." };

// D-427: the read's own title row is not a person's; a re-read that carried Signet's draft (D-521) is not either.
const changedRows = named(["requirement.added", "requirement.edited", "requirement.removed"], "anyone");

export const EVENT_HOLDS: Record<RequirementEvent, Hold> = {
  "requirement.added": changedRows,
  "requirement.edited": changedRows,
  "requirement.removed": changedRows,
  "requirement.moved": movedRows,
  "requirement.owner_assigned": rowsWhere((r) => r.proposed_domain_owner_id),
  "requirement.expert_set": rowsWhere((r) => r.expert_set_by),
  // D-523: a tick is the person's word on these words; an untick gives the row back.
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

const all =
  <T>(rows: (db: Db, rfp_id: string) => T[], pick: (row: T) => Iterable<string | null | undefined> | string | null | undefined): Rows =>
  (db, rfp_id) =>
    rows(db, rfp_id).flatMap((r) => {
      const v = pick(r);
      return typeof v === "string" || v == null ? [v] : [...v];
    });

const gates = (db: Db, rfp_id: string) => db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all();
const heldGate = (g: typeof requirement_gates.$inferSelect) => g.final_disposition !== "unresolved" || !!g.decided_by;

/** Every column that names a requirement row, as `table.column`; a JSON column's key follows a dot. */
export const COLUMN_HOLDS: Record<string, Hold> = {
  "department_asks.requirement_id": all((db, id) => db.select().from(department_asks).where(eq(department_asks.rfp_id, id)).all(), (r) => r.requirement_id),
  "rfp_opportunities.matrix_after_requirement_id": all((db, id) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).all(), (r) => r.matrix_after_requirement_id),
  "retrieval_snapshots.requirement_id": { never: "A frozen retrieval set; a new row drafts from a new one." },
  "requirements.parent_requirement_id": { never: "The read sets it." },
  "requirements.place_read.from_requirement_id": { never: "The read sets it." },
  "requirement_links.requirement_id": all((db, id) => db.select().from(requirement_links).where(eq(requirement_links.rfp_id, id)).all(), (r) => r.requirement_id),
  "requirement_links.answered_by_requirement_id": all((db, id) => db.select().from(requirement_links).where(eq(requirement_links.rfp_id, id)).all(), (r) => r.answered_by_requirement_id),
  "outline_items.requirement_id": rowsSetOut,
  "matrix_notes.requirement_id": all((db, id) => db.select().from(matrix_notes).where(eq(matrix_notes.rfp_id, id)).all(), (r) => r.requirement_id),
  "answer_comments.requirement_id": all((db, id) => db.select().from(answer_comments).where(eq(answer_comments.rfp_id, id)).all(), (r) => r.requirement_id),
  // A gate holds its row once decided or once a person made it or chose its department (D-209, D-584).
  "requirement_gates.requirement_id": (db, rfp_id) => [...gates(db, rfp_id).filter(heldGate).map((g) => g.requirement_id), ...personGatedRows(db, rfp_id)],
  // D-402: a "Select one" group a person made one gate.
  "requirement_gates.choice_requirement_ids": all(gates, (g) => g.choice_requirement_ids ?? []),
  "response_items.requirement_id": personDraftWork,
  "sme_questions.requirement_id": all((db, id) => db.select().from(sme_questions).where(eq(sme_questions.rfp_id, id)).all(), (r) => r.requirement_id),
  "buyer_questions.requirement_id": { never: "Read again lets go of the row and keeps the question (rereadRequirements)." },
  "expert_documents.heading_requirement_id": all((db, id) => db.select().from(expert_documents).where(eq(expert_documents.rfp_id, id)).all(), (r) => r.heading_requirement_id),
  "expert_documents.covered_requirement_ids": all((db, id) => db.select().from(expert_documents).where(eq(expert_documents.rfp_id, id)).all(), (r) => r.covered_requirement_ids ?? []),
  "required_artifacts.form_place.requirement_id": all((db, id) => db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, id)).all(), (r) => r.form_place?.requirement_id),
  "answer_outcome_marks.requirement_id": all((db, id) => db.select().from(answer_outcome_marks).where(eq(answer_outcome_marks.rfp_id, id)).all(), (r) => r.requirement_id),
  "exhibit_ties.requirement_id": all((db, id) => db.select().from(exhibit_ties).where(eq(exhibit_ties.rfp_id, id)).all(), (r) => r.requirement_id),
  "word_pictures.requirement_id": all((db, id) => db.select().from(word_pictures).where(eq(word_pictures.rfp_id, id)).all(), (r) => r.requirement_id),
};

/** The rows Read again leaves alone. */
export function heldRows(db: Db, rfp_id: string): Set<string> {
  const held = new Set<string>();
  const run = new Set<Rows>();
  for (const hold of [...Object.values(EVENT_HOLDS), ...Object.values(COLUMN_HOLDS), ...Object.values(REQUIREMENT_FIELDS)]) {
    if (typeof hold !== "function" || run.has(hold)) continue;
    run.add(hold);
    for (const id of hold(db, rfp_id)) if (id) held.add(id);
  }
  return held;
}
