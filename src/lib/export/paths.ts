import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { workflow_events } from "@/lib/domain/schema";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { recordEvent as appendEvent } from "@/lib/domain/events";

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

/** The export modules' narrower spelling of `lib/domain/events`'s writer: system actor by default, optional fields nulled. */
export function recordEvent(
  db: Db | Tx,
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
  return appendEvent(db, {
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
    });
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

/**
 * S-04. What an export was built from (answer ids and versions, the source file), as one hash.
 * A repeat download of the same inputs serves the file already written and records nothing new,
 * so a refresh or a second click doesn't fill the audit trail.
 */
export function exportKey(parts: readonly string[]): string {
  return crypto.createHash("sha256").update(parts.join("\n")).digest("hex");
}

/** The last export of this kind (and object) when it was built from the same inputs and its file is still on disk. */
export function reusableExport(db: Db, rfp_id: string, event_type: WorkflowEventType, key: string, related_object_id?: string): { event: ExportEventRow; file: string } | undefined {
  const last = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, event_type), ...(related_object_id ? [eq(workflow_events.related_object_id, related_object_id)] : [])))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (!last || last.metadata.key !== key || typeof last.metadata.path !== "string") return undefined;
  const file = path.resolve(process.cwd(), last.metadata.path);
  return fs.existsSync(file) ? { event: last, file } : undefined;
}
