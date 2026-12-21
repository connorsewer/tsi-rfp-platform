import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { decideProposed } from "@/lib/changes/proposed";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { jobs, proposed_changes, workflow_events } from "@/lib/domain/schema";
import { DRAFTING_KIND, drafterLive } from "@/lib/extract/jobs";
import { answerName } from "@/lib/write/answer-name";
import { reverserOf } from "./reversers";
import { changeOf, CLOSED, type Kept } from "./undo-core";
import { rowNamers } from "@/lib/extract/row-name";

/**
 * D-568. What one unit of work changed, for its Undo: an Ask turn (Undo this turn) or an agent's
 * call (undo_call). A unit is one actor and one id, the id its charge put on everything it wrote
 * (`turn_id` on each event and on each background run's payload, the batch of each proposal), never
 * a correlation id: a plan edit keeps its own (`task-edit-…`) and a section its own (`section-…`).
 * Its reversing events name the unit in `undoes_turn`. An Ask turn id and an agent's call id
 * (`agent.<name>:<op>:<id>`) never collide, and the actor keeps every other person's and agent's
 * events out.
 */

export const unitIdOf = sql`json_extract(${workflow_events.metadata}, '$.turn_id')`;
const undoesOf = sql`json_extract(${workflow_events.metadata}, '$.undoes_turn')`;

/** The events these units wrote for this actor, newest first. */
export function unitEvents(db: Db, actor_id: string, unit_ids: readonly string[]): WorkflowEventRow[] {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, actor_id), inArray(unitIdOf, [...unit_ids])))
    .orderBy(desc(workflow_events.sequence))
    .all();
}

/** The events an undo of these units has reversed already, by the id each reversing event names. */
export function reversedIds(db: Db, actor_id: string, unit_ids: readonly string[]): Set<string> {
  const rows = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, actor_id), inArray(undoesOf, [...unit_ids])))
    .all();
  return new Set(rows.map((r) => r.metadata.reverses).filter((id): id is string => typeof id === "string"));
}

/** A unit's changes Undo can still take back, newest first, each with its events newest first. */
export function openChanges(db: Db, actor_id: string, unit_id: string): Map<string, WorkflowEventRow[]> {
  const done = reversedIds(db, actor_id, [unit_id]);
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of unitEvents(db, actor_id, [unit_id])) {
    if (!reverserOf(e) || done.has(e.event_id)) continue;
    changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  }
  return changes;
}

/** The answer words these units proposed for this actor: text changes, batched by unit. */
export function unitProposals(db: Db, actor_id: string, unit_ids: readonly string[]) {
  return db
    .select()
    .from(proposed_changes)
    .where(and(inArray(proposed_changes.batch_id, [...unit_ids]), isNull(proposed_changes.action), eq(proposed_changes.created_by, actor_id)))
    .all();
}

/**
 * Withdraws the answer words a unit proposed that still wait, each rejected as any proposal is, with
 * `note`, so its event names the unit undone. Ones someone accepted, or on an RFP closed since, stay
 * and are listed. Returns how many it withdrew.
 */
export function withdrawProposals(db: Db, actor_id: string, unit_id: string, kept: Kept[], note: string): number {
  let withdrawn = 0;
  const named = rowNamers(db);
  for (const p of unitProposals(db, actor_id, [unit_id])) {
    const what = `New words for ${answerName(db, p.target_id, named)}`;
    if (p.decision === "accepted") kept.push({ what, why: `They were accepted${p.result_version ? ` as version ${p.result_version}` : ""}, so they stay; the earlier words are in the answer's history.` });
    if (p.decision !== "pending") continue;
    const r = decideProposed(db, { change_id: p.proposed_change_id, decision: "rejected", actor_id, note, undoes_turn: unit_id });
    if (r.ok) withdrawn++;
    else kept.push({ what, why: r.code === "rfp_closed" ? CLOSED : r.message });
  }
  return withdrawn;
}

const jobUnit = sql<string>`json_extract(${jobs.payload}, '$.turn_id')`;

/** The unfinished background runs these units started that are still live. A cancelled drafting run counts until its writer stops. */
export function liveJobs(db: Db, unit_ids: readonly string[]): { kind: string; unit_id: string }[] {
  if (!unit_ids.length) return [];
  return db
    .select({ job: jobs, unit_id: jobUnit })
    .from(jobs)
    .where(and(inArray(jobUnit, [...unit_ids]), isNull(jobs.finished_at)))
    .all()
    .filter(({ job }) => drafterLive(job))
    .map(({ job, unit_id }) => ({ kind: job.kind, unit_id }));
}

/** Whether a background run this unit started is still writing: a drafting run, or another run. */
export function stillWriting(db: Db, unit_id: string): "drafting" | "run" | null {
  const live = liveJobs(db, [unit_id]);
  if (live.some((job) => job.kind === DRAFTING_KIND)) return "drafting";
  return live.length ? "run" : null;
}
