import fs from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import type { WorkflowEventType } from "@/lib/domain/enums";

/**
 * WO-export. Every export is a new file under `data/exports/<rfp_id>/`. The
 * package folder and the demo source folder are read-only (BR-007): an original
 * is never edited in place, only copied and filled.
 */
export function exportDir(rfp_id: string): string {
  const dir = path.join(process.cwd(), "data", "exports", rfp_id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** ponytail: minute resolution, so two exports inside one minute overwrite each other. Add seconds if that ever bites. */
export function stamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

/** Path relative to the repo, which is what a person reads and what the UI shows. */
export const shortPath = (absolute: string) => path.relative(process.cwd(), absolute);

export type ExportEventRow = typeof workflow_events.$inferSelect;

/** Append-only (AGENTS.md rule 7). Nothing in this module updates or deletes one. */
export function recordEvent(
  db: Db,
  event: {
    rfp_id: string;
    event_type: WorkflowEventType;
    actor_id: string;
    actor_type?: "user" | "system";
    correlation_id: string;
    previous_state?: string | null;
    new_state?: string | null;
    reason?: string | null;
    related_object_type?: string | null;
    related_object_id?: string | null;
    metadata: Record<string, unknown>;
  },
): ExportEventRow {
  return db
    .insert(workflow_events)
    .values({
      correlation_id: event.correlation_id,
      rfp_id: event.rfp_id,
      event_type: event.event_type,
      actor_type: event.actor_type ?? "system",
      actor_id: event.actor_id,
      previous_state: event.previous_state ?? null,
      new_state: event.new_state ?? null,
      reason: event.reason ?? null,
      related_object_type: event.related_object_type ?? null,
      related_object_id: event.related_object_id ?? null,
      metadata: event.metadata,
    })
    .returning()
    .get();
}

/** The last time this export ran. The counts live on the event, so the page reads them here. */
export function lastEvent(db: Db, rfp_id: string, event_type: WorkflowEventType): ExportEventRow | undefined {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, event_type)))
    .orderBy(desc(workflow_events.sequence))
    .get();
}
