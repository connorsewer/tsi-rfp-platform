import { and, desc, eq, inArray, getTableColumns } from "drizzle-orm";
import { typeByRule } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { peopleNames } from "@/lib/people/roster";
import { label } from "@/lib/rfp/labels";
import { actorName } from "@/lib/shell/people";
import { fileOfRows } from "./list-confirm";
import { REMOVED_STATUS } from "./outline";

/** D-352: a row a person or Ask took off the list, as the page lists it under its file to put back. */
export interface RemovedRowView {
  id: string;
  /** Its number, or its place in the list ("#40") when the file prints none. */
  label: string;
  text: string;
  /** What it was before it was removed, in the list's own type words: "Question", "Heading 2". */
  was: string;
  by: string;
  at: string;
  /** The file it was read from; null for a row a person typed. */
  file: string | null;
}

/**
 * The removed rows of an RFP, in list order, each with its latest removal. Rows Signet itself took off
 * (a read again) are left out: only a removal someone made is theirs to take back here.
 */
export function removedRows(db: Db, rfp_id: string, roster = peopleNames(db)): RemovedRowView[] {
  const rows = db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.status, REMOVED_STATUS))).orderBy(requirements.ordinal).all();
  if (!rows.length) return [];
  const events = db
    .select({ ...getTableColumns(workflow_events), actor_type: typeByRule() })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.removed"), inArray(workflow_events.related_object_id, rows.map((r) => r.requirement_id))))
    .orderBy(desc(workflow_events.sequence))
    .all();
  // A removal that undid a Put back reads as the removal before it: the row is back as that person left it.
  const undid = (e: (typeof events)[number]) => typeof (e.metadata as { reverses?: unknown } | null)?.reverses === "string";
  const last = new Map<string, (typeof events)[number]>();
  for (const e of events) {
    const id = e.related_object_id;
    if (!id) continue;
    const kept = last.get(id);
    if (!kept || (undid(kept) && !undid(e))) last.set(id, e);
  }
  const labelOf = new Map(db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.id, r.label ?? `#${r.ordinal + 1}`] as const));
  const files = fileOfRows(db, rfp_id, rows);
  return rows.flatMap((r) => {
    const e = last.get(r.requirement_id);
    if (!e || e.actor_type === "system") return [];
    const m = (e.metadata ?? {}) as { kind?: string; heading_level?: number | null; joined_into?: string };
    // A row joined into another is taken back by undoing that join, on the row it went into.
    if (typeof m.kind !== "string" || typeof m.joined_into === "string") return [];
    return [
      {
        id: r.requirement_id,
        label: labelOf.get(r.requirement_id)!,
        text: r.requirement_text,
        was: m.kind === "heading" ? `Heading ${m.heading_level ?? 1}` : label(m.kind),
        by: actorName(e.actor_id, roster),
        at: e.event_at,
        file: files.get(r.requirement_id) ?? null,
      },
    ];
  });
}
