import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirement_gates, requirements } from "@/lib/domain/schema";
import { REMOVED_STATUS } from "./outline";

/**
 * D-402. The choices of a one-choice gate that are still on the RFP's list, in their saved order. A choice row that
 * Read again replaced, or a person removed or joined into another row, is no longer a choice. With fewer than two
 * left, the gate is an ordinary gate again: empty list.
 */
export function liveChoiceIds(db: Db, gate: Pick<typeof requirement_gates.$inferSelect, "rfp_id" | "choice_requirement_ids">): string[] {
  const ids = gate.choice_requirement_ids ?? [];
  if (!ids.length) return [];
  const live = new Set(
    db
      .select({ id: requirements.requirement_id, rfp_id: requirements.rfp_id, status: requirements.status })
      .from(requirements)
      .where(inArray(requirements.requirement_id, ids))
      .all()
      .filter((r) => r.rfp_id === gate.rfp_id && r.status !== REMOVED_STATUS)
      .map((r) => r.id),
  );
  const kept = ids.filter((id) => live.has(id));
  return kept.length >= 2 ? kept : [];
}
