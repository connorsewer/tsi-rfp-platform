import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";

/**
 * D-151. The inventory's "Suspected missing" list, and a person clearing an item once it is handled
 * (found, asked for, or not needed). A handled item leaves the list, stays on the record, and a new
 * inventory that names it again under the same words doesn't bring it back. Undo reopens it.
 */

/** The same item in other spacing or case is the same item. */
export const missingKey = (item: string) => item.trim().toLowerCase().replace(/\s+/g, " ");

export interface HandledMissing {
  item: string;
  by: string;
  at: string;
  note: string | null;
}

export interface MissingState {
  open: string[];
  handled: HandledMissing[];
}

/** The latest inventory's suspected-missing items, split into still open and handled. */
export function missingState(db: Db, rfp_id: string): MissingState {
  const inventory = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package.inventory_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const suspected = ((inventory?.metadata.suspected_missing as string[] | undefined) ?? []).filter((s) => typeof s === "string" && s.trim());
  const latest = new Map<string, typeof workflow_events.$inferSelect>();
  for (const e of db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["package.missing_handled", "package.missing_reopened"])))
    .orderBy(asc(workflow_events.sequence))
    .all()) {
    const item = e.metadata.item;
    if (typeof item === "string") latest.set(missingKey(item), e);
  }
  const open: string[] = [];
  const handled: HandledMissing[] = [];
  const seen = new Set<string>();
  for (const item of suspected) {
    const key = missingKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const e = latest.get(key);
    if (e?.event_type === "package.missing_handled") handled.push({ item, by: e.actor_id, at: e.event_at, note: e.reason });
    else open.push(item);
  }
  return { open, handled };
}

export type MissingResult = { ok: true; message: string } | { ok: false; message: string };

function record(db: Db, input: { rfp_id: string; item: string; actor_id: string; note?: string | null }, event_type: "package.missing_handled" | "package.missing_reopened"): MissingResult {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP doesn't exist." };
  if (isClosed(rfp.s)) return { ok: false, message: "This RFP is closed." };
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, message: "A named person clears an item." };
  const item = input.item.trim().slice(0, 300);
  if (!item) return { ok: false, message: "No item named." };
  db.insert(workflow_events)
    .values({
      correlation_id: `missing-${input.rfp_id}`,
      rfp_id: input.rfp_id,
      event_type,
      actor_type: "user",
      actor_id,
      reason: input.note?.trim().slice(0, 300) || null,
      metadata: { item, key: missingKey(item) },
    })
    .run();
  return { ok: true, message: event_type === "package.missing_handled" ? `"${item}" is handled.` : `"${item}" is back on the list.` };
}

export const handleMissing = (db: Db, input: { rfp_id: string; item: string; actor_id: string; note?: string | null }) => record(db, input, "package.missing_handled");
export const reopenMissing = (db: Db, input: { rfp_id: string; item: string; actor_id: string }) => record(db, input, "package.missing_reopened");
