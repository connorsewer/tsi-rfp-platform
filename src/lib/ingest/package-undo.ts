import { and, asc, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { package_items, workflow_events } from "@/lib/domain/schema";
import type { Db } from "@/lib/domain/db";
import { rounds } from "./corrections";
import { KEEP_UNREAD } from "./file-roles";
import { missingKey } from "./missing";

/**
 * The reverse of each Files and checks act Undo this turn takes back
 * (`@/lib/actions/reverse`). A suspected-missing item goes back by the opposite event, while that
 * event is still the item's newest; a corrected file's fields go back by the same kind of event,
 * sides swapped, while the file still holds what the correction left. The record keeps both.
 */

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const itemOf = (e: WorkflowEventRow) => (typeof meta(e).item === "string" ? (meta(e).item as string) : "");

/** The item's events, oldest first, as `missingState` reads them. */
function itemEvents(db: Db, rfp_id: string, key: string): WorkflowEventRow[] {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["package.missing_handled", "package.missing_reopened"])))
    .orderBy(asc(workflow_events.sequence))
    .all()
    .filter((x) => typeof x.metadata.item === "string" && missingKey(x.metadata.item) === key);
}

/** Handled goes back to open, and reopened back to handled with the words the handling had. */
const reverseMissing: Reverser = (db, e, by) => {
  const item = itemOf(e);
  const events = e.rfp_id && item ? itemEvents(db, e.rfp_id, missingKey(item)) : [];
  if (events.at(-1)?.event_id !== e.event_id) return { ok: false, why: `“${item || "That item"}” has changed since, so it stays as it is now.` };
  const handled = e.event_type === "package.missing_reopened";
  const note = handled ? ([...events].reverse().find((x) => x.event_type === "package.missing_handled" && x.sequence < e.sequence)?.reason ?? null) : null;
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: handled ? "package.missing_handled" : "package.missing_reopened",
    reason: note ?? UNDID,
    metadata: { item, key: missingKey(item), ...reverses(e, by) },
  });
  return { ok: true };
};

/** A corrected file's type, version, Required, Read and year go back while each still holds what the correction left. */
const reverseCorrected: Reverser = (db, e, by) => {
  const m = meta(e) as { before?: Record<string, unknown>; after?: Record<string, unknown>; changed?: string[]; original_filename?: string; round?: number | null; round_before?: number | null };
  const name = `“${m.original_filename ?? "That file"}”`;
  const row = e.related_object_id ? db.select().from(package_items).where(eq(package_items.package_item_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${name} is no longer in the files, so there is nothing to put back.` };
  const changed = (m.changed ?? []) as (keyof typeof row)[];
  const year = "round_before" in m;
  if (!year && (!m.before || !m.after || !changed.length)) return { ok: false, why: `The record does not say what ${name} was before, so it stays as it is now.` };
  if (changed.some((k) => canonical(row[k]) !== canonical(m.after![k]))) return { ok: false, why: `${name} has changed since, so it stays as it is now.` };
  if (year && (rounds(db, e.rfp_id ?? "").get(row.package_item_id) ?? null) !== (m.round ?? null)) return { ok: false, why: `${name} has a different year since, so it stays as it is now.` };
  // D-283: a file read since it stopped being kept without reading can't go back to it.
  if (m.before?.document_type === KEEP_UNREAD && row.text_extracted_at) return { ok: false, why: `Signet has read ${name} since, so it cannot go back to kept without reading.` };
  if (changed.length) {
    db.update(package_items)
      .set(Object.fromEntries(changed.map((k) => [k, m.before![k]])))
      .where(eq(package_items.package_item_id, row.package_item_id))
      .run();
  }
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "package_item.corrected",
    reason: UNDID,
    related_object_type: "package_item",
    related_object_id: row.package_item_id,
    metadata: {
      original_filename: m.original_filename ?? null,
      changed,
      before: m.after ?? {},
      after: m.before ?? {},
      ...(year ? { round: m.round_before ?? null, round_before: m.round ?? null } : {}),
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

export const PACKAGE_REVERSERS = {
  "package.missing_handled": reverseMissing,
  "package.missing_reopened": reverseMissing,
  "package_item.corrected": reverseCorrected,
} satisfies Record<string, Reverser>;
