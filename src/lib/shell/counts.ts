import { notPracticeRaw } from "@/lib/tour/practice-scope";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { inboxCount } from "@/lib/library/inbox";
import { asViewer, openActs, type Act, type Viewer } from "@/lib/today/acts";
import { DONE_STATES } from "@/lib/rfp/lifecycle";

/** Rail counts (docs/ui/pages/shell.md). Plain counts; Today reuses the Today queue's own rule. */
export interface RailCounts {
  today: number;
  rfps: number;
  intake: number;
  review: number;
  inbox: number;
}

/** What the RFPs list opens on (isLive): sent bids waiting to hear aren't work, so they don't count. */
const NOT_LIVE = [...DONE_STATES];

const dueCount = (acts: Act[]) => acts.filter((a) => a.group !== "waiting").length;

/**
 * What Today's acts are read from that can move without a workflow event: a job starting or
 * finishing (its progress ticks are left out, so a running job doesn't reset the count on every
 * poll) and the rows background work adds (packages, extraction, drafts, decision packages,
 * mail, expert questions). Every change a person makes appends an event, so the event
 * sequence covers the rest. One query.
 */
function actsStamp(db: Db): string {
  const r = db.get<Record<string, string | number | null>>(sql`select
    (select coalesce(max(sequence), 0) from workflow_events) as ev,
    (select count(*) from jobs where status in ('queued', 'running')) as live,
    (select max(created_at) from jobs) as started,
    (select max(finished_at) from jobs) as finished,
    (select max(rowid) from rfp_opportunities) as rfps,
    (select max(rowid) from package_items) as pkg,
    (select max(rowid) from requirements) as reqs,
    (select max(rowid) from response_items) as responses,
    (select max(rowid) from triage_decision_packages) as packages,
    (select max(rowid) from intake_events) as intake,
    (select max(rowid) from sme_questions) as sme`);
  return Object.values(r ?? {}).join("|");
}

const memo = new WeakMap<Db, Map<string, { key: string; acts: Act[] }>>();

/**
 * Audit N3. A viewer's Today acts for the rail, worked out once per viewer until something is
 * written or the minute turns (acts go due and overdue with the clock), not on every page and every
 * shell poll, as `inboxCount` does. So the rail can trail the clock by up to a minute. The Today
 * page itself still reads its acts fresh. The Today count and the rail's own RFPs (rail-rfps.ts)
 * both read it, so one shell read works the acts out at most once.
 */
export function railActs(db: Db, who: string | Viewer, now: Date = new Date()): Act[] {
  const viewer = asViewer(who);
  const whoKey = `${viewer.keeper ? "keeper" : "-"}:${viewer.ids.join(",")}`;
  const key = `${actsStamp(db)}|${now.toISOString().slice(0, 16)}`;
  let byViewer = memo.get(db);
  if (!byViewer) memo.set(db, (byViewer = new Map()));
  const hit = byViewer.get(whoKey);
  if (hit && hit.key === key) return hit.acts;
  const acts = openActs(db, viewer, now);
  byViewer.set(whoKey, { key, acts });
  return acts;
}

/** The rail's Today count, from `railActs`. */
export const todayCount = (db: Db, who: string | Viewer, now: Date = new Date()): number => dueCount(railActs(db, who, now));

/** `acts` is the request's own Today list when the caller already has it (audit T-07). */
export function railCounts(db: Db, actorId: string | Viewer, now: Date = new Date(), acts?: Act[]): RailCounts {
  const one = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  const notLive = sql.join(NOT_LIVE.map((s) => sql`${s}`), sql`, `);
  return {
    today: acts ? dueCount(acts) : todayCount(db, actorId, now),
    rfps: one(sql`select count(*) as n from rfp_opportunities where lifecycle_state not in (${notLive}) and ${sql.raw(notPracticeRaw("rfp_id"))}`),
    // Audit 2 SH-08: the same rule as the Intake page's "waiting on a person": no outcome recorded yet.
    intake: one(sql`select count(*) as n from intake_events where review_outcome is null`),
    // D-049: what the review page holds (review-queue.ts): sent back or stale, then usable answers nobody has reviewed.
    review: one(sql`select count(*) as n from content_items where trust_status in ('review_needed', 'stale')
      or (trust_status = 'imported_unreviewed'
        and content_type in ('atomic_answer', 'past_response_example')
        and coalesce(json_extract(metadata, '$.shelf'), 'answers') = 'answers'
        and json_extract(metadata, '$.refine.duplicate_of') is null
        and not exists (select 1 from json_each(coalesce(json_extract(metadata, '$.refine.quality'), '[]')) where value in ('empty', 'pointer_only')))`),
    // D-028: approved and expert answers waiting to be offered to the library.
    inbox: inboxCount(db),
  };
}
