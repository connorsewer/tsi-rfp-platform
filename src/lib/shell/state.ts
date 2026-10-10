import { and, eq, inArray, notInArray } from "drizzle-orm";
import { label } from "@/lib/rfp/labels";
import { rfpShortName } from "@/lib/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { content_items, jobs, rfp_opportunities } from "@/lib/domain/schema";
import type { Act, Viewer } from "@/lib/today/acts";
import { railCounts, type RailCounts } from "./counts";
import { isDemoMode } from "./demo";
import { QUIET_KINDS } from "@/lib/chain/queue";
import { hintFor } from "@/lib/tour/hints";
import { FRESH, onboardingFor } from "@/lib/tour/onboarding";
import type { Me, Role } from "@/lib/auth/accounts";
import { tourSampleRfp } from "@/lib/tour/sample";
import { tourHref } from "@/lib/tour/steps";
import { askOn } from "@/lib/ask/flag";
import { askWaiting } from "@/lib/ask/waiting";
import { askEnded, askRunning } from "./away";
import type { AskEnded, AskRunning } from "./away-words";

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
  /** D-131. The person's place in getting started, for the tour card and the page hint. */
  onboarding: {
    role: Role;
    chaptersDone: string[];
    /** The line that says what this page is for, the first time this person opens it. */
    hint: { id: string; text: string; href: string | null } | null;
  };
  /** Ask UI, Needs you: the conversation where something in Ask waits on this person (`askWaiting`), for the dot and the button to open. Null while Ask is off. */
  askWaiting: string | null;
  /** R10: the person's turn still running, for the Ask button's working dot and the tab title's dot while Ask isn't in front. Null while Ask is off. */
  askRunning: AskRunning | null;
  /** R10: how the turn the browser watched running came out (`watch`), matched by its id. Null until it ends, and while Ask is off. */
  askEnded: AskEnded | null;
}

/** The page hint for this person on this path, with "Show me" pointed at the page's tour card. */
export function pageHint(db: Db, path: string, seen: string[]): ShellState["onboarding"]["hint"] {
  const found = hintFor(path, seen);
  if (!found) return null;
  const { hint } = found;
  const rfpId = hint.chapter === "flow" ? (found.rfpId ?? tourSampleRfp(db)) : null;
  const href = hint.chapter === "flow" && !rfpId ? null : tourHref({ chapter: hint.chapter, step: hint.step, rfpId });
  return { id: hint.id, text: hint.text, href };
}

export function shellState(db: Db, path: string, actorId: string | Viewer, acts?: Act[], me?: Pick<Me, "actorId" | "role">, watch?: string | null): ShellState {
  const asking = !!me && askOn();
  const started = me ? onboardingFor(db, me.actorId) : FRESH;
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
    jobs: running.map((j) => j.progress_message ?? `${label(j.kind)} running`),
    demo: isDemoMode(),
    onboarding: { role: me?.role ?? "viewer", chaptersDone: started.chaptersDone, hint: me ? pageHint(db, path, started.hintsSeen) : null },
    askWaiting: asking ? askWaiting(db, me.actorId) : null,
    askRunning: asking ? askRunning(db, me.actorId) : null,
    askEnded: asking && watch ? askEnded(db, me.actorId, watch) : null,
  };
}
