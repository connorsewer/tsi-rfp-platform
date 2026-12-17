import { and, asc, eq, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { changeOf, reverseChanges } from "@/lib/actions/undo-core";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { workflow_events } from "@/lib/domain/schema";
import { countGrouped } from "@/lib/format/count";
import { meta, UPLOAD_BATCH } from "./document-undo";

/** D-639. The page's Undo for one press of Add a document; each add comes back through the one reverser registry (`unaddDocument`). */

/** The adds one press wrote for this person, oldest first. */
function batchEvents(db: Db, actor_id: string, batch_id: string): WorkflowEventRow[] {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.created"), eq(workflow_events.actor_id, actor_id), sql`json_extract(${workflow_events.metadata}, '$.upload_batch') = ${batch_id}`))
    .orderBy(asc(workflow_events.sequence))
    .all() as WorkflowEventRow[];
}

/** Whether a reversing event already names this add. */
function undone(db: Db, e: WorkflowEventRow): boolean {
  return !!db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.deleted"), sql`json_extract(${workflow_events.metadata}, '$.reverses') = ${e.event_id}`))
    .get();
}

const titleOf = (e: WorkflowEventRow) => `“${String(meta(e).title ?? meta(e).file_name ?? "A document")}”`;

/**
 * The page's Undo for one press of Add a document. It takes back what it can and says in one line why the rest stays;
 * it never fails as a whole. Only the person who pressed can take their press back.
 */
export function undoDocumentBatch(db: Db, principal: Principal, input: { batch_id: string }): { ok: boolean; message: string; back: number; kept: number } {
  if (!UPLOAD_BATCH.test(input.batch_id)) return { ok: false, message: "Nothing in that change can be undone here.", back: 0, kept: 0 };
  const events = batchEvents(db, principal.actor_id, input.batch_id);
  if (!events.length) return { ok: false, message: "Nothing in that change can be undone here.", back: 0, kept: 0 };
  const open = events.filter((e) => !undone(db, e));
  if (!open.length) return { ok: false, message: "That change was already undone.", back: 0, kept: 0 };
  const changes = new Map<string, WorkflowEventRow[]>();
  for (const e of [...open].reverse()) changes.set(changeOf(e), [...(changes.get(changeOf(e)) ?? []), e]);
  const done = db.transaction((tx) =>
    reverseChanges(tx, changes.values(), { principal, undoes_turn: input.batch_id, reason: "Undo in Add a document took this back." }, { what: (es) => titleOf(es[0]!), independent: true }),
  );
  const back = done.reversed.length;
  const kept = done.kept.length;
  const why = [...new Set(done.kept.map((k) => k.why.replace(/^“[^”]*” stays: /, "").replace(/\.$/, "")))];
  const rest = kept ? ` ${kept} ${kept === 1 ? "stays" : "stay"}: ${why.join("; ")}.` : "";
  if (!back) return { ok: false, message: `Nothing was taken out.${rest}`, back, kept };
  return { ok: true, message: `Took ${countGrouped(back, "document")} back out of the library.${rest}`, back, kept };
}
