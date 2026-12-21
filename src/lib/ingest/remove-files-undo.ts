import { and, desc, eq, inArray } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { Reversing } from "@/lib/actions/reverse";
import { changeOf, reverseChanges } from "@/lib/actions/undo-core";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { package_items, workflow_events } from "@/lib/domain/schema";
import { FILES_RESTORED, removalEvents, removeFiles } from "./remove-files";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The toast's Undo of one removal, or of one Undo of it: each file and each row the act changed goes back, newest first,
 * each while nothing has happened to it since. One that changed stays and is named; the others still go back. Run on the
 * batch this Undo wrote, it removes the files again, so Undo works both ways.
 */
export function undoFilesBatch(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string; batch?: string } {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .filter(removalEvents) as WorkflowEventRow[];
  const files = events.filter((e) => e.event_type === "package_item.removed" || e.event_type === "package_item.restored");
  if (!files.length) return { ok: false, message: "No file was removed or put back, so there is nothing to undo." };
  const back = files[0]!.event_type === "package_item.removed";
  // Undo of putting the files back is the removal again, as a fresh act on the files of the same Add files act, so the
  // rows and Signet's work on them go as the first removal took them.
  if (!back) {
    const first = (files[0]!.metadata as { reverses?: unknown }).reverses;
    const removal = typeof first === "string" ? db.select({ metadata: workflow_events.metadata }).from(workflow_events).where(eq(workflow_events.event_id, first)).get() : undefined;
    const added_in = (removal?.metadata as { added_in?: unknown } | undefined)?.added_in;
    if (typeof added_in !== "string") return { ok: false, message: "The record does not say which files were added together, so they stay as they are." };
    return removeFiles(db, principal, { rfp_id: input.rfp_id, batch: added_in });
  }
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of events) changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  const by: Reversing = { principal, undoes_turn: input.batch, reason: FILES_RESTORED };
  const name = (es: readonly WorkflowEventRow[]) => {
    const m = (es[0]?.metadata ?? {}) as { original_filename?: string; label?: string };
    return m.original_filename ? `“${m.original_filename}”` : (m.label ?? "A question");
  };
  const r = db.transaction((tx) => reverseChanges(tx, changes.values(), by, { what: name, independent: true }));
  const ids = [...new Set(files.map((f) => f.related_object_id).filter((id): id is string => !!id))];
  const now = db.select({ id: package_items.package_item_id, removed: package_items.removed_at }).from(package_items).where(inArray(package_items.package_item_id, ids)).all();
  const filesDone = now.filter((f) => !f.removed).length;
  if (!r.reversed.length) return { ok: false, message: r.kept[0] ? r.kept[0].why : "Nothing changed: each file and question changed since." };
  const said = `${count(filesDone, "file")} back on the package.`;
  const kept = r.kept.map((k) => `${k.what} stays as it is: ${k.why}`);
  return { ok: true, message: [said, ...kept].join(" "), batch: principal.correlation_id };
}
