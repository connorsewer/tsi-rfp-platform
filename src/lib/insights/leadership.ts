import { deadlineState } from "@/lib/rfp/deadline-state";
import { liveReceipts } from "@/lib/export/receipts";
import { and, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { bid_decisions, intake_events, rfp_opportunities } from "@/lib/domain/schema";
import { countedOutcomes } from "@/lib/outcomes/signals";
import { winRate, type WinRate } from "@/lib/outcomes/outcomes";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { calendarDaysBetween, instantMs, readInstant, teamZone, zoneOr } from "@/lib/time/zone";
import type { RiskLevel } from "@/lib/shell/prioritize";
import { AWAITING_STATES, BEFORE_DECISION, span, states, WENT_OUT_STATES } from "@/lib/rfp/lifecycle";
import { stageLabel, stageOfState } from "@/lib/rfp/stages";
import { notPractice } from "@/lib/tour/practice-scope";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { DUE_WINDOW_DAYS } from "./filter-words";
import { inRange, keeps, lastQuarters, NO_FILTER, periodRange, previousRange, scopeOf, type InsightsFilter, type Range } from "./filter";
import { noResultCount, sentLongAgo } from "./no-result";
import { passReasonLabel } from "@/lib/crm/pass-reasons";
import { dueWords, keep, quarterKey, type Members } from "./members";
import { monthDay } from "@/lib/format/date";
import { lifecycleWord as stateWords } from "@/lib/rfp/state-words";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { deadlineShort } from "@/lib/format/deadline";
import { doneCounts } from "@/lib/review/question-done";
import { DAY_MS } from "@/lib/time/day";

export { lastQuarters } from "./filter";

/**
 * Insights › Leadership. Read-only rollups over what the app already records: where the open
 * RFPs are, what's due, how bids turn out and how long they take. Nothing here calls a model.
 */

/**
 * Lifecycle states folded into the stages the app shows (stages.ts stageOfState), so leadership reads
 * the same names as the stage bar. Submitted bids wait apart; closed states sit outside.
 */
export const STAGE_GROUPS: ReadonlyArray<{ key: string; label: string; states: readonly RfpLifecycleState[] }> = [
  ...(["triage", "plan", "draft", "review", "submit"] as const).map((key) => ({
    key,
    label: stageLabel(key),
    states: span("package_acquisition", "submission_ready").filter((s) => stageOfState(s) === key),
  })),
  { key: "awaiting", label: "Awaiting outcome", states: states(AWAITING_STATES) },
];

const OPEN_STATES = new Set<string>(STAGE_GROUPS.flatMap((g) => g.states));
const AFTER_SUBMISSION = AWAITING_STATES;

export interface StageCount {
  key: string;
  label: string;
  count: number;
  /** Sum of estimated total value where one is recorded. */
  value_usd: number;
  /** How many of `count` carry a value, so a partial sum is never read as the whole. */
  valued: number;
}

export interface DueRow {
  rfp_id: string;
  short_name: string;
  lifecycle_state: string;
  submission_deadline: string;
  submission_timezone: string | null;
  days: number;
  /** D-332: its deadline's moment has gone by (on the day itself too), as the header's chip reads it. */
  late: boolean;
  schedule: RiskLevel | null;
  /** D-480: its questions, and how many are done (lib/review/question-done.ts). */
  questions: number;
  done: number;
  /** Written answers a person approved, of the written answers there are. */
  approved: number;
  written: number;
}

export interface QuarterResult {
  label: string;
  won: number;
  lost: number;
}

export interface CycleTime {
  /** Median whole days from intake (or the RFP's creation) to its first submission receipt. */
  median_days: number | null;
  submitted: number;
}

export interface FunnelStep {
  key: "received" | "pursued" | "submitted" | "won";
  label: string;
  count: number;
  value_usd: number;
  valued: number;
}

/** Every RFP from arrival to award, why bids are passed, and how many submitted bids are still unheard. */
export interface Funnel {
  steps: FunnelStep[];
  /** Decided bids: won plus lost. The won step's rate is over these, not over everything submitted. */
  decided: number;
  awaiting: { count: number; value_usd: number; over_90_days: number };
  passed: number;
  pass_reasons: Array<{ reason: string; count: number }>;
}

export interface LeadershipInsights {
  active: { count: number; value_usd: number; valued: number };
  /** `active` less the bids already submitted: what the team is still working. */
  live: { count: number; value_usd: number; valued: number };
  funnel: Funnel;
  stages: StageCount[];
  due: DueRow[];
  /** Not yet past the deadline, due inside DUE_WINDOW_DAYS. */
  due_30: number;
  /** Past the deadline and not submitted: counted here, never as due or at risk. */
  late_30: number;
  /** Due inside DUE_WINDOW_DAYS with the schedule in red, not yet past the deadline. */
  at_risk_30: number;
  win: WinRate;
  quarters: QuarterResult[];
  cycle: CycleTime;
  /** D-327: the period just before the chosen one, for the comparison lines; null on All time. */
  before: { win: WinRate; cycle: CycleTime } | null;
  /** D-327: with a company chosen, RFPs that have none (left out, never hidden). */
  no_company: number;
  /** D-327: no RFP matches Company. */
  none_match: boolean;
  /** Bids sent long ago with no result, for the win rate tile (D-326), with Company applied. */
  no_result: number;
}

/** A stage row's line in the panel: "Nov 3 · In 5 days", "Oct 19 · Late 9 days", "No deadline". */
function dueNote(r: { submission_deadline: string | null; submission_timezone: string | null }, now: Date): string {
  const at = r.submission_deadline ? readInstant(r.submission_deadline, r.submission_timezone) : null;
  if (!at || !r.submission_deadline) return "No deadline";
  return `Due ${deadlineShort(r.submission_deadline, r.submission_timezone)} · ${dueWords(calendarDaysBetween(now, at, zoneOr(r.submission_timezone)))}`;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Submitted in `range`, or in the 12 months to now when the period is All time (the tile's own window). */
function cycleTime(db: Db, now: Date, ids: Set<string> | null = null, range: Range | null = null): CycleTime {
  const rfps = db
    .select({ rfp_id: rfp_opportunities.rfp_id, created_at: rfp_opportunities.created_at, received: intake_events.received_datetime })
    .from(rfp_opportunities)
    .leftJoin(intake_events, sql`${intake_events.intake_event_id} = ${rfp_opportunities.intake_event_id}`)
    // D-132: practice RFPs stay out. D-145: so do duplicates.
    .where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all();
  const firstReceipt = new Map<string, string>();
  for (const r of liveReceipts(db).map((x) => ({ rfp_id: x.rfp_id, at: x.submitted_at }))) {
    const prev = firstReceipt.get(r.rfp_id);
    if (!prev || r.at < prev) firstReceipt.set(r.rfp_id, r.at);
  }
  const span = range ?? { start: now.getTime() - 365 * DAY_MS, end: Infinity };
  const days: number[] = [];
  for (const r of rfps) {
    const end = firstReceipt.get(r.rfp_id);
    if (!end || !keeps(ids, r.rfp_id)) continue;
    const endMs = new Date(end).getTime();
    const startMs = new Date(r.received ?? r.created_at).getTime();
    if (Number.isNaN(endMs) || Number.isNaN(startMs) || endMs < span.start || endMs >= span.end || endMs < startMs) continue;
    days.push(Math.round((endMs - startMs) / DAY_MS));
  }
  return { median_days: median(days), submitted: days.length };
}

function quarters(db: Db, now: Date, ids: Set<string> | null = null, m?: Members): QuarterResult[] {
  const qs = lastQuarters(now).map((q) => ({ ...q, won: 0, lost: 0 }));
  // Settled outcomes only, like the win rate. Its own timeline: Company applies, Period does not (D-327).
  for (const o of countedOutcomes(db).values()) {
    if (!o.confirmed_at || !keeps(ids, o.rfp_id)) continue;
    const t = new Date(o.confirmed_at).getTime();
    const q = qs.find((x) => t >= x.start && t < x.end);
    if (!q) continue;
    q[o.final_outcome]++;
    keep(m, `quarter:${quarterKey(q.label)}`, { rfp_id: o.rfp_id, note: `${o.final_outcome === "won" ? "Won" : "Lost"} · confirmed ${monthDay(o.confirmed_at, teamZone())}`, weight: t });
  }
  return qs.map(({ label, won, lost }) => ({ label, won, lost }));
}

const PRE_DECISION = new Set<string>(BEFORE_DECISION);
const SUBMITTED = WENT_OUT_STATES;
const PASS_REASON = /^Reason for pass: ([^.]+)\./;

/** Received, pursued, submitted, won; with the pass reasons and the submitted bids still unheard. */
export function funnel(db: Db, now = new Date(), ids: Set<string> | null = null, range: Range | null = null, m?: Members): Funnel {
  // D-132: practice RFPs stay out. D-145: an RFP entered twice counts once. D-327: Company, and Period by the date received.
  const received = new Map(
    db
      .select({ rfp_id: rfp_opportunities.rfp_id, at: intake_events.received_datetime })
      .from(rfp_opportunities)
      .leftJoin(intake_events, sql`${intake_events.intake_event_id} = ${rfp_opportunities.intake_event_id}`)
      .all()
      .map((r) => [r.rfp_id, r.at] as const),
  );
  const rfps = db
    .select()
    .from(rfp_opportunities)
    .where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all()
    .filter((r) => keeps(ids, r.rfp_id) && inRange(range, received.get(r.rfp_id) ?? r.created_at));
  const step = (key: FunnelStep["key"], label: string, rows: typeof rfps): FunnelStep => {
    for (const r of rows) {
      const at = received.get(r.rfp_id) ?? r.created_at;
      keep(m, `funnel:${key}`, { rfp_id: r.rfp_id, note: `${stateWords(r.lifecycle_state, teamFeaturesOn())} · received ${monthDay(at, teamZone())}`, weight: new Date(at).getTime() });
    }
    const vals = rows.map((r) => r.estimated_total_value_usd).filter((v): v is number => typeof v === "number");
    return { key, label, count: rows.length, value_usd: vals.reduce((a, b) => a + b, 0), valued: vals.length };
  };
  const pursued = rfps.filter((r) =>
    r.decision_state === "pursue" || r.decision_state === "conditional_pursue"
      ? r.lifecycle_state !== "no_pursue_closed"
      : !PRE_DECISION.has(r.lifecycle_state) && r.lifecycle_state !== "no_pursue_closed" && r.lifecycle_state !== "cancelled_closed",
  );
  const submitted = rfps.filter((r) => SUBMITTED.has(r.lifecycle_state) || (r.lifecycle_state === "cancelled_closed" && r.submission_state === "confirmed"));
  const won = rfps.filter((r) => r.lifecycle_state === "won_closed");
  const lost = rfps.filter((r) => r.lifecycle_state === "lost_closed");

  const awaiting = rfps.filter((r) => AFTER_SUBMISSION.has(r.lifecycle_state));
  const over90 = awaiting.filter((r) => sentLongAgo(r, now)).length;

  const passedIds = new Set(rfps.filter((r) => r.lifecycle_state === "no_pursue_closed").map((r) => r.rfp_id));
  const latest = new Map<string, string>();
  for (const d of db.select().from(bid_decisions).orderBy(bid_decisions.decided_at, sql`rowid`).all()) {
    if (passedIds.has(d.rfp_id)) latest.set(d.rfp_id, d.decision === "no_pursue" ? d.rationale : "");
  }
  const reasons = new Map<string, number>();
  for (const id of passedIds) {
    const reason = PASS_REASON.exec(latest.get(id) ?? "")?.[1]?.trim() ?? "No reason recorded";
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    keep(m, `pass:${reason}`, { rfp_id: id, note: passReasonLabel(reason) });
  }

  return {
    steps: [step("received", "Received", rfps), step("pursued", "Pursued", pursued), step("submitted", "Submitted", submitted), step("won", "Won", won)],
    decided: won.length + lost.length,
    awaiting: { count: awaiting.length, value_usd: awaiting.reduce((a, r) => a + (r.estimated_total_value_usd ?? 0), 0), over_90_days: over90 },
    passed: passedIds.size,
    pass_reasons: [...reasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => (a.reason === "No reason recorded" ? 1 : b.reason === "No reason recorded" ? -1 : b.count - a.count)),
  };
}

/** `m`, when given, collects what each bar counts (D-327 part c), keyed as the panel's `open`. */
export function leadershipInsights(db: Db, now = new Date(), f: InsightsFilter = NO_FILTER, m?: Members): LeadershipInsights {
  const scope = scopeOf(db, f);
  const ids = scope.ids;
  const range = periodRange(f.period, now);
  const prev = previousRange(f.period, now);
  // Live work is as of now: Company applies, Period does not (D-327).
  const rows = portfolioRows(db, now).filter((r) => OPEN_STATES.has(r.lifecycle_state) && keeps(ids, r.rfp_id));
  const values = new Map(
    db
      .select({ rfp_id: rfp_opportunities.rfp_id, v: rfp_opportunities.estimated_total_value_usd })
      .from(rfp_opportunities)
      .all()
      .map((r) => [r.rfp_id, r.v] as const),
  );

  const stages = STAGE_GROUPS.map((g) => {
    const inStage = rows.filter((r) => (g.states as readonly string[]).includes(r.lifecycle_state));
    for (const r of inStage) keep(m, `stage:${g.key}`, { rfp_id: r.rfp_id, note: dueNote(r, now), weight: -(instantMs(r.submission_deadline, r.submission_timezone) || Infinity) });
    const vals = inStage.map((r) => values.get(r.rfp_id)).filter((v): v is number => typeof v === "number");
    return { key: g.key, label: g.label, count: inStage.length, value_usd: vals.reduce((a, b) => a + b, 0), valued: vals.length };
  });

  // Due soon: open RFPs not yet submitted, deadline passed or inside DUE_WINDOW_DAYS, the same horizon as the KPI. Soonest first.
  const due: DueRow[] = [];
  for (const r of rows) {
    if (AFTER_SUBMISSION.has(r.lifecycle_state) || !r.submission_deadline) continue;
    const at = readInstant(r.submission_deadline, r.submission_timezone);
    if (!at) continue;
    // Calendar days on the RFP's own clock (D-053), as the RFPs list and the RFP header count them.
    const days = calendarDaysBetween(now, at, zoneOr(r.submission_timezone));
    if (days > DUE_WINDOW_DAYS) continue;
    // Read only for the RFPs on the list: the rule needs each RFP's destinations.
    const p = doneCounts(db, r.rfp_id);
    due.push({
      rfp_id: r.rfp_id,
      short_name: r.short_name,
      lifecycle_state: r.lifecycle_state,
      submission_deadline: r.submission_deadline,
      submission_timezone: r.submission_timezone,
      days,
      late: deadlineState(r.submission_deadline, r.submission_timezone, now)?.kind === "late",
      schedule: r.schedule,
      questions: p.questions,
      done: p.done,
      approved: p.approved,
      written: p.written,
    });
  }
  due.sort((a, b) => a.submission_deadline.localeCompare(b.submission_deadline));
  const inWindow = due.filter((d) => d.days <= DUE_WINDOW_DAYS);

  return {
    active: {
      count: rows.length,
      value_usd: stages.reduce((a, s) => a + s.value_usd, 0),
      valued: stages.reduce((a, s) => a + s.valued, 0),
    },
    live: (() => {
      const working = stages.filter((g) => g.key !== "awaiting");
      return {
        count: working.reduce((a, g) => a + g.count, 0),
        value_usd: working.reduce((a, g) => a + g.value_usd, 0),
        valued: working.reduce((a, g) => a + g.valued, 0),
      };
    })(),
    funnel: funnel(db, now, ids, range, m),
    stages,
    due,
    due_30: inWindow.filter((d) => !d.late).length,
    late_30: inWindow.filter((d) => d.late).length,
    at_risk_30: inWindow.filter((d) => d.schedule === "red" && !d.late).length,
    // Results by the date each was confirmed.
    win: winRate(db, (o) => keeps(ids, o.rfp_id) && inRange(range, o.confirmed_at)),
    quarters: quarters(db, now, ids, m),
    cycle: cycleTime(db, now, ids, range),
    before: prev ? { win: winRate(db, (o) => keeps(ids, o.rfp_id) && inRange(prev, o.confirmed_at)), cycle: cycleTime(db, now, ids, prev) } : null,
    no_company: scope.no_company,
    none_match: ids !== null && ids.size === 0,
    no_result: noResultCount(db, now, ids),
  };
}
