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
import { setReplaces } from "./replaces";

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
  const m = meta(e) as { before?: Record<string, unknown>; after?: Record<string, unknown>; changed?: string[]; original_filename?: string; round?: number | null; round_before?: number | null; to_signet?: boolean };
  const name = `“${m.original_filename ?? "That file"}”`;
  const row = e.related_object_id ? db.select().from(package_items).where(eq(package_items.package_item_id, e.related_object_id)).get() : undefined;
  if (!row) return { ok: false, why: `${name} is no longer in the files, so there is nothing to put back.` };
  const changed = (m.changed ?? []) as (keyof typeof row)[];
  const year = "round_before" in m;
  // Item 4 S1: "Let Signet decide" may change no field (it only hands them back); its Undo hands them to the person again.
  if (!year && !m.to_signet && (!m.before || !m.after || !changed.length)) return { ok: false, why: `The record does not say what ${name} was before, so it stays as it is now.` };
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

/**
 * D-524. A person's "Replaces" goes back to the link the file had before, while the file still has
 * the link the act left and the earlier link can stand again. A name match while a file was added is
 * part of adding it, not a person's act, so Undo doesn't take it.
 */
const reverseReplaces: Reverser = Object.assign(
  (db: Db, e: WorkflowEventRow, by: Parameters<Reverser>[2]) => {
    const m = meta(e) as { supersedes_package_item_id?: string | null; before?: string | null; original_filename?: string | null };
    const name = `“${m.original_filename ?? "That file"}”`;
    const row = e.related_object_id ? db.select().from(package_items).where(eq(package_items.package_item_id, e.related_object_id)).get() : undefined;
    if (!row || !e.rfp_id) return { ok: false as const, why: `${name} is no longer in the files, so there is nothing to put back.` };
    if ((row.supersedes_package_item_id ?? null) !== (m.supersedes_package_item_id ?? null)) return { ok: false as const, why: `${name} has changed since, so it stays as it is now.` };
    const back = setReplaces(
      db,
      { rfp_id: e.rfp_id, package_item_id: row.package_item_id, replaces: m.before ?? null, by: { actor_type: "user", actor_id: by.principal.actor_id, correlation_id: by.principal.correlation_id, via: by.principal.via } },
      { reason: by.reason ?? UNDID, metadata: reverses(e, by) },
    );
    if (!back.ok) return { ok: false as const, why: `${back.message} So ${name} stays as it is now.` };
    return { ok: true as const };
  },
  { takes: (e: WorkflowEventRow) => meta(e).by_person === true },
);

export const PACKAGE_REVERSERS = {
  "package_item.superseded": reverseReplaces,
  "package.missing_handled": reverseMissing,
  "package.missing_reopened": reverseMissing,
  "package_item.corrected": reverseCorrected,
} satisfies Record<string, Reverser>;
