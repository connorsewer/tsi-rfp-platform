import { notPracticeRaw } from "@/lib/tour/practice-scope";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { keptPerFile } from "@/lib/domain/kept-per-file";
import { revisionOf } from "@/lib/domain/revisions";
import { inboxCount } from "@/lib/library/inbox";
import { libraryToReview } from "@/lib/library/review-progress";
import { openActs, rfpActs, type Act, type Viewer } from "@/lib/today/acts";
import { DONE_STATES } from "@/lib/rfp/lifecycle";
import { dataToFix } from "@/lib/insights/data-fix";
import { SLOW_READ_MS, splits, untimed, type Part } from "@/lib/log/timed";

/** Rail counts (docs/ui/pages/shell.md). Plain counts; Today reuses the Today queue's own rule. */
export interface RailCounts {
  today: number;
  rfps: number;
  intake: number;
  review: number;
  inbox: number;
  /** D-326: the rows on Insights › Data to fix. */
  fix: number;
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
function actsStamp(db: Db): { events: string; rest: string } {
  const { ev, ...rest } =
    db.get<Record<string, string | number | null>>(sql`select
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
    (select max(rowid) from sme_questions) as sme`) ?? {};
  return { events: String(ev ?? 0), rest: Object.values(rest).join("|") };
}

/** Acts go due and overdue with the clock, by the hour or the day, so held acts may trail it by this much. */
const CLOCK_MS = 5 * 60_000;
const clockOf = (at: Date) => Math.floor(at.getTime() / CLOCK_MS);

// The role is in the key: acts a role cannot complete are left out, and two callers build viewers on their own (D-555).
const whoOf = (viewer: Viewer) => `${viewer.keeper ? "keeper" : "-"}:${viewer.role ?? ""}:${viewer.ids.join(",")}`;

interface Held {
  events: string;
  rest: string;
  clock: number;
  acts: Act[];
}

/** By viewer. One for pages and /api/shell, so the acts a page works out after its response are the ones the shell reads next. */
const heldActs = (db: Db) => keptPerFile(db, "rail_acts", () => new Map<string, Held>());
/** The viewers whose acts are already set to be worked out after a response, so presses in a row queue one run, not one each. */
const pendingActs = (db: Db) => keptPerFile(db, "rail_acts_pending", () => new Set<string>());

/** Runs work after the response is sent: `after` from next/server, handed in by a caller inside a request. */
export type Defer = (work: () => void) => void;

/**
 * A viewer's Today acts for the rail, worked out once per viewer until something is
 * written or `CLOCK_MS` passes, not on every page and every shell poll, as `inboxCount` does. The Today
 * page itself still reads its acts fresh. The Today count and the rail's own RFPs (rail-rfps.ts)
 * both read it, so one shell read works the acts out at most once.
 *
 * Every act a person takes appends an event, so the event stamp moves on every press, and working the
 * acts out again took about 0.75 s on live (11-20) on the page drawn after it. With `defer`, a change that
 * is only new events or the clock hands back the held acts and works them out again after the response;
 * the shell reads once more when its state says `held` (shell-state.tsx). Any other change (a job, a new
 * row) still works them out here. Only the root layout passes `defer`: Ask, /api/shell and Today read fresh.
 */
export function railActs(db: Db, viewer: Viewer, now: Date = new Date(), defer?: Defer): { acts: Act[]; held: boolean } {
  const whoKey = whoOf(viewer);
  const stamp = actsStamp(db);
  const byViewer = heldActs(db);
  const hit = byViewer.get(whoKey);
  const current = (h: Held | undefined, s: { events: string; rest: string }, at: Date) => !!h && h.events === s.events && h.rest === s.rest && h.clock === clockOf(at);
  if (hit && current(hit, stamp, now)) return { acts: hit.acts, held: false };
  const work = (at: Date, s: { events: string; rest: string }) => {
    const t = splits();
    const acts = openActs(db, viewer, at, t.part);
    t.log("shell", "rail acts worked out", { deferred: !!defer }, SLOW_READ_MS);
    byViewer.set(whoKey, { events: s.events, rest: s.rest, clock: clockOf(at), acts });
    return acts;
  };
  if (!defer || !hit || hit.rest !== stamp.rest) return { acts: work(now, stamp), held: false };
  const waiting = pendingActs(db);
  if (!waiting.has(whoKey)) {
    waiting.add(whoKey);
    defer(() => {
      waiting.delete(whoKey);
      const at = new Date();
      const s = actsStamp(db);
      // The shell may have worked them out while this waited.
      if (!current(byViewer.get(whoKey), s, at)) work(at, s);
    });
  }
  return { acts: hit.acts, held: true };
}

/**
 * One RFP's acts for its own pages, worked out once per viewer until something is written, that RFP's record or the
 * team's moves (D-655), or `CLOCK_MS` passes. Of all writes, only a running job's progress leaves them as they are.
 */
export function heldRfpActs(db: Db, viewer: Viewer, rfp_id: string, now: Date = new Date()): Act[] {
  const byKey = keptPerFile(db, "rfp_acts", () => new Map<string, { stamp: string; acts: Act[] }>());
  const key = `${rfp_id}|${whoOf(viewer)}`;
  const { events, rest } = actsStamp(db);
  const stamp = [events, rest, revisionOf(db, rfp_id), clockOf(now)].join("|");
  const hit = byKey.get(key);
  if (hit?.stamp === stamp) return hit.acts;
  const acts = rfpActs(db, viewer, rfp_id, now);
  byKey.set(key, { stamp, acts });
  return acts;
}

const heldFix = (db: Db) => keptPerFile(db, "fix_count", (): { key: string; n: number } => ({ key: "", n: 0 }));

/**
 * The Data to fix total for the Insights tab, worked out again only when an RFP, an outcome or a
 * workflow event is written, or the minute turns (deadlines pass with the clock), not on every shell poll.
 */
export function fixCount(db: Db, now: Date = new Date()): number {
  const r = db.get<Record<string, string | number | null>>(sql`select
    (select coalesce(max(sequence), 0) from workflow_events) as ev,
    (select max(rowid) from rfp_opportunities) as rfps,
    (select max(updated_at) from rfp_opportunities) as touched,
    (select max(rowid) from outcome_records) as outcomes`);
  const key = `${Object.values(r ?? {}).join("|")}|${now.toISOString().slice(0, 16)}`;
  const held = heldFix(db);
  if (held.key !== key) Object.assign(held, { n: dataToFix(db, now).total, key });
  return held.n;
}

export const todayCount = (db: Db, viewer: Viewer, now: Date = new Date()): number => dueCount(railActs(db, viewer, now).acts);

/** `acts` is the request's own Today list and `inbox` its Inbox count, when the caller already has them. */
export function railCounts(db: Db, viewer: Viewer, now: Date = new Date(), acts?: Act[], part: Part = untimed, inbox?: number): RailCounts {
  const one = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  const notLive = sql.join(NOT_LIVE.map((s) => sql`${s}`), sql`, `);
  return {
    today: acts ? dueCount(acts) : part("today", () => todayCount(db, viewer, now)),
    rfps: one(sql`select count(*) as n from rfp_opportunities where lifecycle_state not in (${notLive}) and ${sql.raw(notPracticeRaw("rfp_id"))}`),
    // The same rule as the Intake page's "waiting on a person": no outcome recorded yet.
    intake: one(sql`select count(*) as n from intake_events where review_outcome is null`),
    // D-049: the Library's To review tab, from the one library review count (review-progress.ts).
    review: part("review", () => libraryToReview(db)),
    // D-028: approved and expert answers waiting to be offered to the library.
    inbox: inbox ?? part("inbox", () => inboxCount(db)),
    fix: part("fix", () => fixCount(db, now)),
  };
}
