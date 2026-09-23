import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, review_requests, sme_questions, tasks } from "@/lib/domain/schema";
import { median } from "./leadership";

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

export interface TeamInsights {
  open_tasks: number;
  overdue_tasks: number;
  sme_waiting: number;
  /** Whole days the longest-waiting SME question has waited. */
  oldest_wait_days: number | null;
  reviews_waiting: number;
  reply_median_days: number | null;
  answered: number;
  work: FunctionWork[];
  replies: FunctionReply[];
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

const DAY = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function teamInsights(db: Db, now = new Date()): TeamInsights {
  const nowIso = now.toISOString();
  const roster = new Map(db.select({ id: people.person_id, name: people.name, dept: people.department }).from(people).all().map((p) => [p.id, p] as const));

  const byFn = new Map<string, FunctionWork & { load: Map<string, number> }>();
  const add = (kind: WorkKind, personId: string | null, fallback: string | null) => {
    const person = personId ? roster.get(personId) : undefined;
    const fn = person?.dept?.trim() || functionFor(fallback);
    const w = byFn.get(fn) ?? { fn, people: [], counts: { tasks: 0, sme: 0, reviews: 0 }, total: 0, load: new Map<string, number>() };
    w.counts[kind]++;
    w.total++;
    if (person) w.load.set(person.name, (w.load.get(person.name) ?? 0) + 1);
    byFn.set(fn, w);
  };

  const open = db.select().from(tasks).where(inArray(tasks.status, ["not_started", "in_progress", "blocked", "at_risk"])).all();
  for (const t of open) add("tasks", t.owner_id, t.owner_role);

  const waiting = db.select().from(sme_questions).where(inArray(sme_questions.status, ["awaiting_response", "overdue"])).all();
  for (const q of waiting) add("sme", q.sme_person_id, q.domain);

  const reviews = db
    .select()
    .from(review_requests)
    .where(inArray(review_requests.status, ["open"]))
    .all()
    .filter((r) => r.expires_at > nowIso);
  for (const r of reviews) add("reviews", r.reviewer_person_id, r.requested_domain);

  const work = [...byFn.values()]
    .map(({ load, ...w }) => ({ ...w, people: [...load.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n) }))
    .sort((a, b) => b.total - a.total || a.fn.localeCompare(b.fn));

  // Reply time: from dispatch approval (or creation) to the answer, per function.
  const answered = db.select().from(sme_questions).where(inArray(sme_questions.status, ["answered"])).all();
  const days = new Map<string, number[]>();
  const all: number[] = [];
  for (const q of answered) {
    if (!q.answered_at) continue;
    const start = new Date(q.dispatch_approved_at ?? q.created_at).getTime();
    const end = new Date(q.answered_at).getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end < start) continue;
    const d = (end - start) / DAY;
    const person = q.sme_person_id ? roster.get(q.sme_person_id) : undefined;
    const fn = person?.dept?.trim() || functionFor(q.domain);
    days.set(fn, [...(days.get(fn) ?? []), d]);
    all.push(d);
  }
  const replies = [...days.entries()]
    .map(([fn, ds]) => ({ fn, median_days: round1(median(ds)!), answered: ds.length }))
    .sort((a, b) => b.median_days - a.median_days || a.fn.localeCompare(b.fn));

  const waitStarts = waiting.map((q) => new Date(q.dispatch_approved_at ?? q.created_at).getTime()).filter((t) => !Number.isNaN(t));
  const overall = median(all);
  return {
    open_tasks: open.length,
    overdue_tasks: open.filter((t) => t.due_at < nowIso).length,
    sme_waiting: waiting.length,
    oldest_wait_days: waitStarts.length ? Math.max(0, Math.floor((now.getTime() - Math.min(...waitStarts)) / DAY)) : null,
    reviews_waiting: reviews.length,
    reply_median_days: overall === null ? null : round1(overall),
    answered: all.length,
    work,
    replies,
  };
}
