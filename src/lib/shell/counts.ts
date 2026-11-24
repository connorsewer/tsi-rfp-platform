import { notPracticeRaw } from "@/lib/tour/practice-scope";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { inboxCount } from "@/lib/library/inbox";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { asViewer, openActs, type Act, type Viewer } from "@/lib/today/acts";
import { DONE_STATES } from "@/lib/rfp/lifecycle";
import { dataToFix } from "@/lib/insights/data-fix";
import { SLOW_READ_MS, timed } from "@/lib/log/timed";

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

interface Held {
  /** The events, the other stamps and the minute the acts were worked out at. */
  events: string;
  rest: string;
  minute: string;
  acts: Act[];
}

const memo = new WeakMap<Db, Map<string, Held>>();
/** The viewers whose acts are already set to be worked out after a response, so presses in a row queue one run, not one each. */
const pending = new WeakMap<Db, Set<string>>();

/** Runs work after the response is sent: `after` from next/server, handed in by a caller inside a request. */
export type Defer = (work: () => void) => void;

/**
 * A viewer's Today acts for the rail, worked out once per viewer until something is
 * written or the minute turns (acts go due and overdue with the clock), not on every page and every
 * shell poll, as `inboxCount` does. So the rail can trail the clock by up to a minute. The Today
 * page itself still reads its acts fresh. The Today count and the rail's own RFPs (rail-rfps.ts)
 * both read it, so one shell read works the acts out at most once.
 *
 * Every act a person takes appends an event, so the event stamp moves on every press, and working the
 * acts out again took about 0.75 s on live (11-20) on the page drawn after it. With `defer`, a change that
 * is only new events or the minute hands back the held acts and works them out again after the response;
 * the shell reads once more when its state says `held` (shell-state.tsx). Any other change (a job, a new
 * row) still works them out here. Only the root layout passes `defer`: Ask, /api/shell and Today read fresh.
 */
export function railActs(db: Db, who: string | Viewer, now: Date = new Date(), defer?: Defer): { acts: Act[]; held: boolean } {
  const viewer = asViewer(who);
  // The role is in the key: acts a role cannot complete are left out, and two callers build viewers on their own (D-555).
  const whoKey = `${viewer.keeper ? "keeper" : "-"}:${viewer.role ?? ""}:${viewer.ids.join(",")}`;
  const stamp = actsStamp(db);
  const minute = now.toISOString().slice(0, 16);
  let byViewer = memo.get(db);
  if (!byViewer) memo.set(db, (byViewer = new Map()));
  const hit = byViewer.get(whoKey);
  if (hit && hit.events === stamp.events && hit.rest === stamp.rest && hit.minute === minute) return { acts: hit.acts, held: false };
  const work = (at: Date, s: { events: string; rest: string }) => {
    const acts = timed("shell", "rail acts worked out", () => openActs(db, viewer, at, { held: true }), () => ({ deferred: !!defer }), SLOW_READ_MS);
    byViewer.set(whoKey, { events: s.events, rest: s.rest, minute: at.toISOString().slice(0, 16), acts });
    return acts;
  };
  if (!defer || !hit || hit.rest !== stamp.rest) return { acts: work(now, stamp), held: false };
  let waiting = pending.get(db);
  if (!waiting) pending.set(db, (waiting = new Set()));
  if (!waiting.has(whoKey)) {
    waiting.add(whoKey);
    defer(() => {
      waiting.delete(whoKey);
      work(new Date(), actsStamp(db));
    });
  }
  return { acts: hit.acts, held: true };
}

const fixMemo = new WeakMap<Db, { key: string; n: number }>();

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
  const hit = fixMemo.get(db);
  if (hit && hit.key === key) return hit.n;
  const n = dataToFix(db, now).total;
  fixMemo.set(db, { key, n });
  return n;
}

export const todayCount = (db: Db, who: string | Viewer, now: Date = new Date()): number => dueCount(railActs(db, who, now).acts);

/** `acts` is the request's own Today list when the caller already has it. */
/** Runs one named part of a read: the shell's state read passes its own, to time each count. */
type Part = <T>(name: string, f: () => T) => T;
const untimed: Part = (_name, f) => f();

export function railCounts(db: Db, actorId: string | Viewer, now: Date = new Date(), acts?: Act[], part: Part = untimed): RailCounts {
  const one = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  const notLive = sql.join(NOT_LIVE.map((s) => sql`${s}`), sql`, `);
  return {
    today: acts ? dueCount(acts) : part("today", () => todayCount(db, actorId, now)),
    rfps: one(sql`select count(*) as n from rfp_opportunities where lifecycle_state not in (${notLive}) and ${sql.raw(notPracticeRaw("rfp_id"))}`),
    // The same rule as the Intake page's "waiting on a person": no outcome recorded yet.
    intake: one(sql`select count(*) as n from intake_events where review_outcome is null`),
    // D-049: the Library's To review tab, from the one library review count (review-progress.ts).
    review: part("review", () => libraryReviewProgress(db).toReview),
    // D-028: approved and expert answers waiting to be offered to the library.
    inbox: part("inbox", () => inboxCount(db)),
    fix: part("fix", () => fixCount(db, now)),
  };
}
