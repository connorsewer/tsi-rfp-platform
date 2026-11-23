import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";

/** A copy made to be edited outside Signet: the Word working copy and the Excel working copy. The portal copy is for pasting, so it is not one. */
const COPY_OUT = ["export.word_downloaded", "export.xlsx_working_copy"] as const;

/**
 * D-566: whether a Word or Excel working copy of this RFP was downloaded after the last copy came back.
 * The library takes the words in Signet when the receipt is recorded, so the Receipt says so: a note,
 * never a stop (D-545).
 */
export function copyOutSinceBack(db: Db, rfp_id: string): boolean {
  const last = db
    .select({ type: workflow_events.event_type })
    .from(workflow_events)
    .where(
      and(
        eq(workflow_events.rfp_id, rfp_id),
        inArray(workflow_events.event_type, [...COPY_OUT, "document_import.uploaded"]),
        sql`coalesce(json_extract(${workflow_events.metadata}, '$.copy'), '') != 'portal'`,
      ),
    )
    .orderBy(desc(workflow_events.sequence))
    .limit(1)
    .get();
  return !!last && last.type !== "document_import.uploaded";
}
