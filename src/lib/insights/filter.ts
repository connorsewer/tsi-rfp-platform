import { and } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ENTITY, type Entity } from "@/lib/domain/enums";
import { rfp_opportunities } from "@/lib/domain/schema";
import { label } from "@/lib/rfp/labels";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { notPractice } from "@/lib/tour/practice-scope";
import { peopleNames } from "@/lib/people/roster";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { writingTeam } from "@/lib/write/owners";
import { PERIOD_LABEL, PERIODS, type Period } from "./filter-words";
import { DAY_MS } from "@/lib/time/day";

export { PERIOD_LABEL, PERIODS, PREVIOUS_LABEL, type Period } from "./filter-words";

/**
 * Insights › the filter row (D-327). Period counts how bids turned out (results, the funnel, time to submit,
 * what was sent, expert replies); live work is always as of now. Company and Writer pick the RFPs every
 * RFP-based number reads. All of it lives in the URL, so a link or Back keeps it.
 */

/** "none" is the RFPs with no company recorded, or with no writer and no lead. */
export type Choice = string | "none" | null;

export interface InsightsFilter {
  period: Period;
  company: Entity | "none" | null;
  /** Team only: a writer's person id, or "none". */
  writer: Choice;
}

export const NO_FILTER: InsightsFilter = { period: "all", company: null, writer: null };

export interface Range {
  start: number;
  end: number;
}

type Search = URLSearchParams | Record<string, string | string[] | undefined>;
const one = (s: Search, k: string): string | null => {
  const v = s instanceof URLSearchParams ? s.get(k) : s[k];
  return (Array.isArray(v) ? v[0] : v) ?? null;
};

/** Reads the filter from a URL. Anything it does not know reads as no filter, never as an error. */
export function parseFilter(search: Search, view: string): InsightsFilter {
  if (view !== "leadership" && view !== "team") return NO_FILTER;
  const period = PERIODS.find((p) => p === one(search, "period")) ?? "all";
  const c = one(search, "company");
  const company = c === "none" ? "none" : (ENTITY.find((e) => e === c) ?? null);
  const w = view === "team" ? one(search, "writer") : null;
  const writer = w && /^[\w.@-]{1,80}$/.test(w) ? w : null;
  return { period, company, writer };
}

export const isFiltered = (f: InsightsFilter) => f.period !== "all" || f.company !== null || f.writer !== null;

/** The query string for a filter, with the view first; defaults are left out so a plain link stays plain. */
export function filterQuery(view: string, f: InsightsFilter): string {
  const q = new URLSearchParams({ view });
  if (f.period !== "all") q.set("period", f.period);
  if (f.company) q.set("company", f.company);
  if (f.writer) q.set("writer", f.writer);
  return q.toString();
}


/** The period's time span, or null for All time. A quarter is the chart's own quarter. */
export function periodRange(period: Period, now: Date): Range | null {
  if (period === "all") return null;
  if (period === "quarter") {
    const q = lastQuarters(now, 1)[0];
    return { start: q.start, end: now.getTime() + 1 };
  }
  return { start: now.getTime() - 365 * DAY_MS, end: now.getTime() + 1 };
}

/** The span just before the period, for its comparison line: the 12 months before, or the whole quarter before. */
export function previousRange(period: Period, now: Date): Range | null {
  if (period === "all") return null;
  if (period === "quarter") {
    const [prev, cur] = lastQuarters(now, 2);
    return { start: prev.start, end: cur.start };
  }
  return { start: now.getTime() - 730 * DAY_MS, end: now.getTime() - 365 * DAY_MS };
}

export function inRange(range: Range | null, at: string | null | undefined): boolean {
  if (!range) return true;
  if (!at) return false;
  const t = new Date(at).getTime();
  return !Number.isNaN(t) && t >= range.start && t < range.end;
}

/** Who writes an RFP: its writers, or its lead when no writer is named (as Bids by analyst counts it). */
export const holdersOf = (r: { proposal_writer_ids: string[]; rfp_lead_id: string | null }): string[] =>
  r.proposal_writer_ids.length ? r.proposal_writer_ids : r.rfp_lead_id ? [r.rfp_lead_id] : [];

export interface Scope {
  /** The RFPs every number reads, or null when Company and Writer are both open. */
  ids: Set<string> | null;
  /** With a company chosen: how many RFPs have none, so the count never hides them. */
  no_company: number;
  /** With a writer chosen: how many RFPs have no writer and no lead. */
  no_writer: number;
}

/** Applies Company and Writer to the RFPs (practice and duplicates already out). */
export function scopeOf(db: Db, f: InsightsFilter): Scope {
  if (!f.company && !f.writer) return { ids: null, no_company: 0, no_writer: 0 };
  const rows = db
    .select({ id: rfp_opportunities.rfp_id, entity: rfp_opportunities.entity, writers: rfp_opportunities.proposal_writer_ids, lead: rfp_opportunities.rfp_lead_id })
    .from(rfp_opportunities)
    .where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all();
  const ids = new Set<string>();
  let no_company = 0;
  let no_writer = 0;
  for (const r of rows) {
    const holders = holdersOf({ proposal_writer_ids: r.writers, rfp_lead_id: r.lead });
    if (!r.entity) no_company++;
    if (!holders.length) no_writer++;
    if (f.company && (f.company === "none" ? r.entity !== null : r.entity !== f.company)) continue;
    if (f.writer && (f.writer === "none" ? holders.length > 0 : !holders.includes(f.writer))) continue;
    ids.add(r.id);
  }
  return { ids, no_company: f.company && f.company !== "none" ? no_company : 0, no_writer: f.writer && f.writer !== "none" ? no_writer : 0 };
}

export const keeps = (ids: Set<string> | null, rfp_id: string | null | undefined): boolean => !ids || (!!rfp_id && ids.has(rfp_id));

export const companyLabel = (c: Entity | "none") => (c === "none" ? "No company" : label(c));

/** The filter in words, for the export dialog and the file's first row: "Last 12 months · UAS · Neil Reforsado". */
export function filterWords(db: Db, f: InsightsFilter): string {
  const parts: string[] = [PERIOD_LABEL[f.period], f.company ? companyLabel(f.company) : "all companies"];
  if (f.writer) parts.push(f.writer === "none" ? "No writer" : (peopleNames(db).get(f.writer) ?? "Not on the people list"));
  return parts.join(" · ");
}

/** Calendar quarter label, e.g. "Q3 2026". */
function quarterLabel(year: number, month0: number): string {
  return `Q${Math.floor(month0 / 3) + 1} ${year}`;
}

/** The last `n` calendar quarters, oldest first, ending with the one `now` falls in, on the team's clock (D-164). */
export function lastQuarters(now: Date, n = 4, zone = teamZone()): Array<{ label: string; start: number; end: number }> {
  const [y, m] = dayInZone(now, zone).split("-").map(Number);
  const q = Math.floor((m - 1) / 3);
  // Midnight on the team's clock on the first of a month, as an instant.
  const first = (year: number, month0: number) => {
    const d = new Date(Date.UTC(year, month0, 1));
    return zonedWallToUtc(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`, "00:00:00", zone);
  };
  const out: Array<{ label: string; start: number; end: number }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const s = new Date(Date.UTC(y, (q - i) * 3, 1));
    out.push({ label: quarterLabel(s.getUTCFullYear(), s.getUTCMonth()), start: first(s.getUTCFullYear(), s.getUTCMonth()).getTime(), end: first(s.getUTCFullYear(), s.getUTCMonth() + 3).getTime() });
  }
  return out;
}

const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Oct to Dec". */
function quarterMonths(now: Date): string {
  const m = (Number(lastQuarters(now, 1)[0].label[1]) - 1) * 3;
  return `${MONTH[m].slice(0, 3)} to ${MONTH[m + 2].slice(0, 3)}`;
}

/** The Period facet's tooltip: which months "This quarter" is. */
export function quarterTip(now: Date): string {
  const q = lastQuarters(now, 1)[0];
  const m = (Number(q.label[1]) - 1) * 3;
  return `This quarter is ${MONTH[m]} to ${MONTH[m + 2]} ${q.label.slice(3)}, counted to today.`;
}

/** The facets' choices: the companies RFPs carry (and "No company" while one has none), and the writing team. */
export function filterChoices(db: Db, view: string, chosen: InsightsFilter = NO_FILTER, now = new Date()): { period: Record<string, string>; company: Record<string, string>; writer?: Record<string, string> } {
  const rows = db
    .select({ entity: rfp_opportunities.entity })
    .from(rfp_opportunities)
    .where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all();
  const have = new Set(rows.map((r) => r.entity));
  const company: Record<string, string> = {};
  // The company in the URL stays a choice even when no RFP carries it, so the menu names it, never its code.
  for (const e of ENTITY) if (have.has(e) || chosen.company === e) company[e] = companyLabel(e);
  if (have.has(null)) company.none = companyLabel("none");
  // A phone has no hover, so the quarter's months are in the choice itself (Design).
  const period = { "12m": PERIOD_LABEL["12m"], quarter: `${PERIOD_LABEL.quarter} (${quarterMonths(now)})` };
  if (view !== "team") return { period, company };
  const writer: Record<string, string> = {};
  for (const p of writingTeam(db)) writer[p.id] = p.name;
  if (chosen.writer && chosen.writer !== "none" && !writer[chosen.writer]) writer[chosen.writer] = peopleNames(db).get(chosen.writer) ?? "Not on the people list";
  writer.none = "No writer";
  return { period, company, writer };
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** The sentences under the row: what Period does not change, then what the filter leaves out (Design MUST 5). */
export function filterNotes(f: InsightsFilter, left: { no_company: number; no_writer?: number; unlinked?: number }): string[] {
  const out: string[] = [];
  if (f.period !== "all") out.push("Period changes only how bids turned out. Open work is always shown as of today.");
  if (left.no_company) out.push(`${n(left.no_company, "RFP with no company is", "RFPs with no company are")} left out.`);
  if (left.no_writer) out.push(`${n(left.no_writer, "RFP with no writer is", "RFPs with no writer are")} left out.`);
  if (left.unlinked) out.push(`${n(left.unlinked, "item not tied to an RFP is", "items not tied to an RFP are")} left out.`);
  return out;
}
