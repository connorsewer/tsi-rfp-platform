import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { settings } from "@/lib/domain/schema";
import { summary, type PurgeReport } from "./summary";
import { DAY_MS } from "@/lib/time/day";

/** How long the keeper hears about the first purge. */
const NOTICE_DAYS = 3;

/**
 * The keeper's Today line about retention, for the first three days after the nightly
 * purge first ran. Reads only the settings row, so Today needn't load the purge or the queue.
 */
export function retentionNotice(db: Db, now = new Date()): { title: string; summary: string } | null {
  const v = db.select().from(settings).where(eq(settings.key, "retention_last")).get()?.value as { last?: PurgeReport; first_at?: string } | undefined;
  if (!v?.last || !v.first_at || now.getTime() - new Date(v.first_at).getTime() > NOTICE_DAYS * DAY_MS) return null;
  const removedAny = Object.keys(v.last.removed).length > 0;
  return {
    title: removedAny ? "Old records were cleared overnight" : "Old records are counted, not yet cleared",
    summary: `${summary(v.last)} The retention values on Policy say how long each kind is kept; nothing is removed under a value still pending approval. The event record, people and the library are never cleared.`,
  };
}
