import { eq } from "drizzle-orm";
import type { Db } from "./db";
import { response_items } from "./schema";

export type ResponseItem = typeof response_items.$inferSelect;

/**
 * The latest `response_items` version per requirement for one RFP, keyed by requirement_id.
 * With `approvedOnly`, a requirement is kept only when that latest version is approved: an
 * approved v2 under an unapproved v3 is an open question, and nothing ships for it (A10, E2).
 */
export function latestResponses(db: Db, rfp_id: string, opts: { approvedOnly?: boolean } = {}): Map<string, ResponseItem> {
  const latest = new Map<string, ResponseItem>();
  for (const row of db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all()) {
    if ((latest.get(row.requirement_id)?.version ?? 0) < row.version) latest.set(row.requirement_id, row);
  }
  if (opts.approvedOnly) for (const [id, row] of latest) if (row.status !== "approved") latest.delete(id);
  return latest;
}
