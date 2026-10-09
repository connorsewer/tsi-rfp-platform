import { and, asc, inArray, isNull } from "drizzle-orm";
import type { TextChange } from "@/lib/changes/proposed";
import type { Db } from "@/lib/domain/db";
import { proposed_changes } from "@/lib/domain/schema";
import { changeRows, type ChangeRow } from "@/lib/export/changes-view";

/**
 * WO-ask step 2 (S2b). The answer words each turn proposed (`answer_revise`), as the one review
 * draws them, by turn: a turn's proposals are its batch. A turn that proposed nothing has none.
 */
export function turnChanges(db: Db, turn_ids: readonly string[]): Record<string, ChangeRow[]> {
  if (!turn_ids.length) return {};
  const changes = db
    .select()
    .from(proposed_changes)
    .where(and(inArray(proposed_changes.batch_id, [...turn_ids]), isNull(proposed_changes.action)))
    .orderBy(asc(proposed_changes.created_at), asc(proposed_changes.proposed_change_id))
    .all() as TextChange[];
  const byTurn = new Map<string, TextChange[]>();
  for (const c of changes) byTurn.set(c.batch_id, [...(byTurn.get(c.batch_id) ?? []), c]);
  return Object.fromEntries([...byTurn].map(([turn, list]) => [turn, changeRows(db, list)]));
}
