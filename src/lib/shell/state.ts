import { and, eq, inArray, notInArray } from "drizzle-orm";
import { rfpShortName } from "@/components/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { content_items, jobs, rfp_opportunities } from "@/lib/domain/schema";
import type { Act, Viewer } from "@/lib/today/acts";
import { railCounts, type RailCounts } from "./counts";
import { isDemoMode } from "./demo";
import { QUIET_KINDS } from "@/lib/chain/queue";

/**
 * Audit T-08. What the shell shows around a page: rail counts, the names behind the ids in
 * the path, and running jobs. The root layout renders it once; after a client navigation the
 * shell asks /api/shell for the new path, because a root layout doesn't re-render then.
 */
export interface ShellState {
  path: string;
  counts: RailCounts;
  rfpId: string | null;
  rfpName: string | null;
  itemId: string | null;
  itemTitle: string | null;
  jobs: string[];
  demo: boolean;
}

export function shellState(db: Db, path: string, actorId: string | Viewer, acts?: Act[]): ShellState {
  const rfpId = /^\/rfps\/([^/?#]+)/.exec(path)?.[1] ?? null;
  const itemId = /^\/content\/([0-9a-f-]{36})/.exec(path)?.[1] ?? null;
  const rfp = rfpId ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get() : undefined;
  const item = itemId ? db.select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, itemId)).get() : undefined;
  // D-067: on an RFP page the stage bar says what that RFP's jobs are doing; the tray keeps the rest.
  const running = db
    .select()
    .from(jobs)
    .where(and(inArray(jobs.status, ["queued", "running"]), notInArray(jobs.kind, [...QUIET_KINDS])))
    .all()
    .filter((j) => !rfpId || j.rfp_id !== rfpId);
  return {
    path,
    counts: railCounts(db, actorId, new Date(), acts),
    rfpId,
    rfpName: rfp ? rfpShortName(rfp) : null,
    itemId,
    itemTitle: item ? (item.title.length > 60 ? `${item.title.slice(0, 58).trimEnd()}…` : item.title) : null,
    jobs: running.map((j) => j.progress_message ?? `${j.kind.replace(/_/g, " ")} running`),
    demo: isDemoMode(),
  };
}
