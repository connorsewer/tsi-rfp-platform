import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { typeByRule } from "@/lib/domain/actor-kind";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { changeRequirementKinds } from "./edit";
import { REMOVED_STATUS } from "./outline";

/** Who the settle events name: Signet, as a reading rule. */
export const PLACE_SETTLE_ACTOR = "extract.placeSettle";

/**
 * R2a (Lite gap review, reading program). A row the two reads split on (`second_read_kind` set while it is listed as a
 * question) that has a place to answer in its file (`answer_slot`, found by `answerSlotFor` in requirements.ts as the
 * row is written) is a question: writers kept 33 of 33 such rows as questions on live (11-19). Signet settles them through
 * the same act a person's kind change uses (`changeRequirementKinds`), as Signet, under the run's correlation id, so
 * Activity, hand-work and Undo work as for a person's settle. A row a person has an event on, or one Signet settled before,
 * is left to people: their kind, or their Undo of Signet's settle, stands. Returns how many it settled. No model call.
 */
export function settleSplitsWithPlace(db: Db, input: { rfp_id: string; correlation_id: string }): { settled: number } {
  const rows = db
    .select({ id: requirements.requirement_id })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, input.rfp_id), eq(requirements.kind, "question"), isNotNull(requirements.second_read_kind), isNotNull(requirements.answer_slot), ne(requirements.status, REMOVED_STATUS)))
    .all()
    .map((r) => r.id);
  if (!rows.length) return { settled: 0 };
  // A row a person worked on is theirs, and so is a row Signet settled before: a person's Undo of that settle stands.
  // Read again's own system events (words changed) do not count as work.
  const worked = new Set(
    db
      .select({ id: workflow_events.related_object_id, actor_id: workflow_events.actor_id, actor_type: typeByRule() })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.related_object_type, "requirement"), inArray(workflow_events.related_object_id, rows)))
      .all()
      .filter((e) => e.actor_type !== "system" || e.actor_id === PLACE_SETTLE_ACTOR)
      .map((e) => e.id),
  );
  const ids = rows.filter((id) => !worked.has(id));
  if (!ids.length) return { settled: 0 };
  const r = changeRequirementKinds(db, { rfp_id: input.rfp_id, requirement_ids: ids, kind: "question", actor_id: PLACE_SETTLE_ACTOR, via: "task", as_signet: { correlation_id: input.correlation_id } });
  return { settled: r.ok ? ids.length : 0 };
}
