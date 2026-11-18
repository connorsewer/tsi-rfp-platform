import { asksLive } from "@/lib/rfp/deadline-state";
import { and, inArray, isNull, ne, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, review_requests, rfp_opportunities, sme_questions, tasks } from "@/lib/domain/schema";
import { isClosed, isLive, WENT_OUT_STATES } from "@/lib/rfp/lifecycle";
import { median } from "./leadership";
import { notPractice } from "@/lib/tour/practice-scope";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { peopleNames } from "@/lib/people/roster";
import { holdersOf, inRange, keeps, NO_FILTER, periodRange, scopeOf, type InsightsFilter, type Range } from "./filter";
import { keep, type Members } from "./members";
import { monthDay } from "@/lib/format/date";
import { count } from "@/lib/format/count";
import { teamZone } from "@/lib/time/zone";
import { DAY_MS } from "@/lib/time/day";

/**
 * Insights › Team. What is waiting on each function, and how fast SMEs answer. Work is grouped
 * by function first (the person's department, or what the role or subject names), then person.
 */

export type WorkKind = "tasks" | "sme" | "reviews";

export interface FunctionWork {
  fn: string;
  /** Names of the people holding this work, most loaded first. Empty when only a role is known. */
  people: string[];
  counts: Record<WorkKind, number>;
  total: number;
}

export interface FunctionReply {
  fn: string;
  median_days: number;
  answered: number;
}

/** One analyst's bids: what they hold now and what they have sent in the last year. */
export interface BidLoad {
  name: string;
  live: number;
  /** Live bids due in the next 14 days. */
  due_soon: number;
  submitted_12m: number;
}

const SENT = WENT_OUT_STATES;

/**
 * Bids per analyst, from who writes each RFP (its lead when no writer is named). Most live
 * work first. Only people who hold a live bid or sent one this year are listed.
 */
export function bidLoad(db: Db, now = new Date(), ids: Set<string> | null = null, range: Range | null = null, writer: string | null = null, m?: Members): BidLoad[] {
  const names = peopleNames(db);
  const soon = now.getTime() + 14 * DAY_MS;
  // Sent in the period, by the deadline; All time keeps the card's own 12 months.
  const span = range ?? { start: now.getTime() - 365 * DAY_MS, end: now.getTime() + 1 };
  const load = new Map<string, BidLoad>();
  // D-132: practice RFPs stay out.
  for (const r of db.select().from(rfp_opportunities).where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id))).all()) {
    if (!keeps(ids, r.rfp_id)) continue;
    // D-327: with a writer chosen, only that writer's line.
    const holders = holdersOf(r).filter((id) => !writer || id === writer);
    const due = r.submission_deadline ? new Date(r.submission_deadline).getTime() : NaN;
    const live = isLive(r.lifecycle_state);
    const sent = SENT.has(r.lifecycle_state) && !Number.isNaN(due) && due >= span.start && due < span.end && due <= now.getTime();
    if (!live && !sent) continue;
    for (const id of holders) {
      // Design MUST 6: a name, never an id.
      const name = names.get(id) ?? "Not on the people list";
      const b = load.get(name) ?? { name, live: 0, due_soon: 0, submitted_12m: 0 };
      if (live) {
        b.live++;
        if (!Number.isNaN(due) && due >= now.getTime() && due <= soon) b.due_soon++;
      }
      if (sent) b.submitted_12m++;
      // Live first, soonest deadline first; then the ones sent, latest first.
      const dueOn = Number.isNaN(due) ? null : monthDay(r.submission_deadline!, teamZone());
      keep(m, `bids:${name}`, { rfp_id: r.rfp_id, note: `${live ? "Live" : "Submitted"} · ${dueOn ? `deadline ${dueOn}` : "no deadline"}`, weight: live ? 2e13 - (Number.isNaN(due) ? 1e13 : due) : due });
      load.set(name, b);
    }
  }
  return [...load.values()].sort((a, b) => b.live - a.live || b.submitted_12m - a.submitted_12m || a.name.localeCompare(b.name));
}

export interface TeamInsights {
  bids: BidLoad[];
  open_tasks: number;
  overdue_tasks: number;
  sme_waiting: number;
  /** Whole days the longest-waiting expert question has waited. */
  oldest_wait_days: number | null;
  reviews_waiting: number;
  reply_median_days: number | null;
  answered: number;
  work: FunctionWork[];
  replies: FunctionReply[];
  /** D-327: with Company or Writer chosen, open work not tied to an RFP, left out. */
  unlinked: number;
  no_company: number;
  no_writer: number;
  /** D-327: no RFP matches Company and Writer. */
  none_match: boolean;
}

/** Words for subjects and roles when no person (or no department) is on record. */
const FUNCTION_WORDS: Record<string, string> = {
  information_security: "InfoSec",
  infosec: "InfoSec",
  it: "IT",
  hr: "HR",
  human_resources: "HR",
  pricing: "Finance",
  finance: "Finance",
  legal: "Legal",
  compliance: "Compliance",
  operations: "Operations",
  rfp_lead: "Proposal team",
  proposal_writer: "Proposal team",
  proposal: "Proposal team",
};

export function functionFor(key: string | null | undefined): string {
  if (!key) return "Unassigned";
  const k = key.toLowerCase().replace(/^sme_/, "");
  if (FUNCTION_WORDS[k]) return FUNCTION_WORDS[k];
  const words = k.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The kind of a waiting item, as the panel says it (Design MUST 7). */
const KIND_WORD: Record<WorkKind, string> = { tasks: "Task", sme: "Expert question", reviews: "Review" };
const round1 = (n: number) => Math.round(n * 10) / 10;

/** `m`, when given, collects what each bar counts (D-327 part c), keyed as the panel's `open`. */
export function teamInsights(db: Db, now = new Date(), f: InsightsFilter = NO_FILTER, m?: Members): TeamInsights {
  const nowIso = now.toISOString();
  const scope = scopeOf(db, f);
  const ids = scope.ids;
  const range = periodRange(f.period, now);
  // D-327: open work follows its RFP's company and writer; work on no RFP is counted apart while either is chosen.
  let unlinked = 0;
  const inScope = (rfp_id: string | null) => {
    if (!ids) return true;
    if (!rfp_id) unlinked++;
    return keeps(ids, rfp_id);
  };
  const roster = new Map(db.select({ id: people.person_id, name: people.name, dept: people.department }).from(people).all().map((p) => [p.id, p] as const));

  const byFn = new Map<string, FunctionWork & { load: Map<string, number> }>();
  const add = (kind: WorkKind, personId: string | null, fallback: string | null, rfp_id: string | null, since: string) => {
    const person = personId ? roster.get(personId) : undefined;
    const fn = person?.dept?.trim() || functionFor(fallback);
    const from = new Date(since).getTime();
    const waited = Math.max(0, Math.floor((now.getTime() - from) / DAY_MS)) || 0;
    const who = person ? person.name : personId ? "Not on the people list" : null;
    // A task not started yet is not waiting: it says when it starts.
    const when = from > now.getTime() ? `Starts ${monthDay(since, teamZone())}` : `Waiting ${count(waited, "day")}`;
    keep(m, `work:${fn}`, { rfp_id, note: [KIND_WORD[kind], who, when].filter(Boolean).join(" · "), weight: waited });
    const w = byFn.get(fn) ?? { fn, people: [], counts: { tasks: 0, sme: 0, reviews: 0 }, total: 0, load: new Map<string, number>() };
    w.counts[kind]++;
    w.total++;
    if (person) w.load.set(person.name, (w.load.get(person.name) ?? 0) + 1);
    byFn.set(fn, w);
  };

  // D-132: practice RFPs stay out of every count here. D-145: so does work left open on a closed RFP
  // (closing one doesn't close its tasks, questions or reviews), duplicates included.
  const closed = new Set(db.select({ id: rfp_opportunities.rfp_id, s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).all().filter((r) => isClosed(r.s)).map((r) => r.id));
  const onOpenRfp = (rfp_id: string | null) => !rfp_id || !closed.has(rfp_id);
  const open = db.select().from(tasks).where(and(inArray(tasks.status, ["not_started", "in_progress", "blocked", "at_risk"]), notPractice(tasks.rfp_id))).all().filter((t) => onOpenRfp(t.rfp_id) && inScope(t.rfp_id));
  for (const t of open) add("tasks", t.owner_id, t.owner_role, t.rfp_id, t.start_at);

  // D-332: an expert question waits only while its RFP is open and before its deadline (asksLive), as on RFPs and Today.
  const live = new Set(db.select().from(rfp_opportunities).all().filter((r) => asksLive(r, now)).map((r) => r.rfp_id));
  const waiting = db.select().from(sme_questions).where(and(inArray(sme_questions.status, ["awaiting_response", "overdue"]), notPractice(sme_questions.rfp_id))).all().filter((q) => onOpenRfp(q.rfp_id) && inScope(q.rfp_id) && (!q.rfp_id || live.has(q.rfp_id)));
  for (const q of waiting) add("sme", q.sme_person_id, q.domain, q.rfp_id, q.dispatch_approved_at ?? q.created_at);

  const reviews = db
    .select()
    .from(review_requests)
    // A shared go/no-go summary is something to read, not work waiting on the person.
    .where(and(inArray(review_requests.status, ["open"]), ne(review_requests.target_type, "go_no_go_summary"), or(isNull(review_requests.rfp_id), notPractice(review_requests.rfp_id))))
    .all()
    .filter((r) => r.expires_at > nowIso && onOpenRfp(r.rfp_id) && inScope(r.rfp_id));
  for (const r of reviews) add("reviews", r.reviewer_person_id, r.requested_domain, r.rfp_id, r.created_at);

  const work = [...byFn.values()]
    .map(({ load, ...w }) => ({ ...w, people: [...load.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n) }))
    .sort((a, b) => b.total - a.total || a.fn.localeCompare(b.fn));

  // Reply time: from dispatch approval (or creation) to the answer, per function.
  const answered = db.select().from(sme_questions).where(and(inArray(sme_questions.status, ["answered"]), notPractice(sme_questions.rfp_id), notDuplicate(sme_questions.rfp_id))).all();
  const days = new Map<string, number[]>();
  const all: number[] = [];
  for (const q of answered) {
    // D-327: by the date answered.
    if (!q.answered_at || !keeps(ids, q.rfp_id) || !inRange(range, q.answered_at)) continue;
    const start = new Date(q.dispatch_approved_at ?? q.created_at).getTime();
    const end = new Date(q.answered_at).getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end < start) continue;
    const d = (end - start) / DAY_MS;
    const person = q.sme_person_id ? roster.get(q.sme_person_id) : undefined;
    const fn = person?.dept?.trim() || functionFor(q.domain);
    days.set(fn, [...(days.get(fn) ?? []), d]);
    keep(m, `reply:${fn}`, { rfp_id: q.rfp_id, note: [`Answered in ${count(round1(d), "day")}`, person?.name ?? (q.sme_person_id ? "Not on the people list" : null)].filter(Boolean).join(" · "), weight: d });
    all.push(d);
  }
  const replies = [...days.entries()]
    .map(([fn, ds]) => ({ fn, median_days: round1(median(ds)!), answered: ds.length }))
    .sort((a, b) => b.median_days - a.median_days || a.fn.localeCompare(b.fn));

  const waitStarts = waiting.map((q) => new Date(q.dispatch_approved_at ?? q.created_at).getTime()).filter((t) => !Number.isNaN(t));
  const overall = median(all);
  return {
    bids: bidLoad(db, now, ids, range, f.writer && f.writer !== "none" ? f.writer : null, m),
    open_tasks: open.length,
    overdue_tasks: open.filter((t) => t.due_at < nowIso).length,
    sme_waiting: waiting.length,
    oldest_wait_days: waitStarts.length ? Math.max(0, Math.floor((now.getTime() - Math.min(...waitStarts)) / DAY_MS)) : null,
    reviews_waiting: reviews.length,
    reply_median_days: overall === null ? null : round1(overall),
    answered: all.length,
    work,
    replies,
    unlinked,
    no_company: scope.no_company,
    no_writer: scope.no_writer,
    none_match: ids !== null && ids.size === 0,
  };
}
