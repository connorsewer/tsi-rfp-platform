import ExcelJS from "exceljs";
import { and } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { countedOutcomes, latestOutcomes } from "@/lib/outcomes/signals";
import { peopleNames } from "@/lib/people/roster";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { topicLabel } from "@/lib/library/labels";
import { libraryProgress } from "@/lib/library/progress";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { label } from "@/lib/rfp/labels";
import { encode } from "@/lib/tsi/governance-map";
import { SCHEDULE_WORD } from "@/lib/rfp/portfolio-views";
import { rfpShortName } from "@/lib/rfp/short-name";
import { dayInZone, readInstant, teamZone, zoneOr } from "@/lib/time/zone";
import { notPractice } from "@/lib/tour/practice-scope";
import { dataToFix } from "./data-fix";
import { companyLabel, filterWords, isFiltered, NO_FILTER, scopeOf, type InsightsFilter } from "./filter";
import { leadershipInsights } from "./leadership";
import { DUE_WINDOW_DAYS } from "./filter-words";
import { libraryInsights } from "./library";
import { teamInsights } from "./team";
import { passReasonLabel } from "@/lib/crm/pass-reasons";
import { zoneWords } from "@/lib/format/date";

/**
 * Insights as Excel (D-327). Each card on a view is one sheet: the numbers the card draws, with a line on how
 * they were counted. The summary workbook is every card of a view plus a "How each number is counted" sheet;
 * a card's Download is its one sheet; "Every RFP" is one row per RFP the numbers are built from. Read-only.
 */

export const EXPORT_VIEWS = ["leadership", "library", "team", "fix"] as const;
export type ExportView = (typeof EXPORT_VIEWS)[number];

type Kind = "text" | "number" | "usd" | "percent" | "date";
export interface Column {
  header: string;
  kind?: Kind;
  width?: number;
}
export type Cell = string | number | null;

export interface Sheet {
  /** Stable, used in the Download link: the card's key, not its title. */
  key: string;
  title: string;
  /** How the numbers on this sheet were counted, in one or two plain sentences. */
  how: string;
  columns: Column[];
  rows: Cell[][];
}

const VIEW_WORDS: Record<ExportView, string> = { leadership: "Leadership", library: "Library", team: "Team", fix: "Data to fix" };

const rate = (won: number, lost: number) => (won + lost > 0 ? won / (won + lost) : null);
/** A deadline's calendar day as the RFP's own clock reads it, as the screen shows it; a deadline with no zone is Eastern. */
const day = (iso: string | null | undefined, zone?: string | null) => {
  const at = readInstant(iso, zone);
  return at ? dayInZone(at, zoneOr(zone)) : null;
};

/** The cards of one view as sheets, in the order the page shows them. */
export function viewSheets(db: Db, view: ExportView, now = new Date(), f: InsightsFilter = NO_FILTER): Sheet[] {
  if (view === "leadership") {
    const d = leadershipInsights(db, now, f);
    return [
      {
        key: "headline",
        title: "Headline numbers",
        how: "The tiles at the top of Leadership. Estimated value adds the values recorded; RFPs valued says how many RFPs carry one.",
        columns: [{ header: "Number" }, { header: "Value", kind: "number" }, { header: "Estimated value", kind: "usd" }, { header: "RFPs valued", kind: "number" }],
        rows: [
          ["Live RFPs", d.live.count, d.live.value_usd, d.live.valued],
          [`Due in ${DUE_WINDOW_DAYS} days`, d.due_30, null, null],
          ["Late", d.late_30, null, null],
          [`At risk in ${DUE_WINDOW_DAYS} days`, d.at_risk_30, null, null],
          ["Win rate (%)", d.win.rate === null ? null : Math.round(d.win.rate * 100), null, null],
          ["Bids won", d.win.won, null, null],
          ["Bids lost", d.win.lost, null, null],
          ["Results waiting on the CRM", d.win.unsettled, null, null],
          ["Bids with no result after 90 days", d.no_result, null, null],
          ["Median days from intake to submission", d.cycle.median_days, null, null],
          ["Submissions that median is over", d.cycle.submitted, null, null],
        ],
      },
      {
        key: "stages",
        title: "Where the open RFPs are",
        how: "Open RFPs by stage. Practice RFPs and duplicates are left out.",
        columns: [{ header: "Stage" }, { header: "RFPs", kind: "number" }, { header: "Estimated value", kind: "usd" }, { header: "Valued", kind: "number" }],
        rows: d.stages.map((s) => [s.label, s.count, s.value_usd, s.valued]),
      },
      {
        key: "quarters",
        title: "Wins and losses by quarter",
        how: "The latest result per RFP, by the quarter the result was confirmed in. The win rate is won over won plus lost.",
        columns: [{ header: "Quarter" }, { header: "Won", kind: "number" }, { header: "Lost", kind: "number" }, { header: "Win rate", kind: "percent" }],
        rows: d.quarters.map((q) => [q.label, q.won, q.lost, rate(q.won, q.lost)]),
      },
      {
        key: "funnel",
        title: "From received to won",
        how: "Every RFP from arrival to award. Pursued leaves out passed and cancelled RFPs; Won is over decided bids, not every bid sent.",
        columns: [{ header: "Step" }, { header: "RFPs", kind: "number" }, { header: "Estimated value", kind: "usd" }, { header: "Valued", kind: "number" }],
        rows: [
          ...d.funnel.steps.map((s): Cell[] => [s.label, s.count, s.value_usd, s.valued]),
          ["Sent, waiting for a result", d.funnel.awaiting.count, d.funnel.awaiting.value_usd, null],
          ["Of those, due more than 90 days ago", d.funnel.awaiting.over_90_days, null, null],
        ],
      },
      {
        key: "pass-reasons",
        title: "Why bids were passed",
        how: "Passed RFPs, by the reason recorded with the decision.",
        columns: [{ header: "Reason" }, { header: "RFPs", kind: "number" }],
        rows: d.funnel.pass_reasons.map((p) => [passReasonLabel(p.reason), p.count]),
      },
      {
        key: "due",
        title: d.late_30 > 0 ? `Late and due in the next ${DUE_WINDOW_DAYS} days` : `Due in the next ${DUE_WINDOW_DAYS} days`,
        how: `Open RFPs due in the next ${DUE_WINDOW_DAYS} days, and any already late. A question is done when a person approved its latest answer, or when its file or buyer form is attached.`,
        columns: [{ header: "RFP", width: 40 }, { header: "Deadline", kind: "date" }, { header: "Days left", kind: "number" }, { header: "Stage" }, { header: "Questions done", kind: "number" }, { header: "Questions", kind: "number" }, { header: "Written answers approved", kind: "number" }, { header: "Schedule" }],
                // A late row's schedule is left empty, as on screen: its deadline already says it is late.
        rows: d.due.map((r) => [r.short_name, day(r.submission_deadline, r.submission_timezone), r.days, label(r.lifecycle_state), r.done, r.questions, r.approved, r.days >= 0 && r.schedule ? SCHEDULE_WORD[r.schedule] : null]),
      },
    ];
  }
  if (view === "team") {
    const d = teamInsights(db, now, f);
    const sent = f.period === "quarter" ? "this quarter" : "in the last 12 months";
    return [
      {
        key: "headline",
        title: "Headline numbers",
        how: "The tiles at the top of Team.",
        columns: [{ header: "Number" }, { header: "Value", kind: "number" }],
        rows: [
          ["Open tasks", d.open_tasks],
          ["Late tasks", d.overdue_tasks],
          ["Expert questions waiting", d.sme_waiting],
          ["Days the oldest question has waited", d.oldest_wait_days],
          ["Median days for an expert to reply", d.reply_median_days],
          ["Expert questions answered", d.answered],
          ["Reviews waiting", d.reviews_waiting],
        ],
      },
      {
        key: "bids",
        title: "Bids by analyst",
        how: `Live bids each person writes (the lead when no writer is named), and bids they sent ${sent}.`,
        columns: [{ header: "Person", width: 28 }, { header: "Live bids", kind: "number" }, { header: "Due in 14 days", kind: "number" }, { header: `Sent ${sent.replace(/^in the last /, "in ")}`, kind: "number" }],
        rows: d.bids.map((b) => [b.name, b.live, b.due_soon, b.submitted_12m]),
      },
      {
        key: "work",
        title: "Open work by function",
        how: "Tasks, expert questions and reviews waiting, by function, and who holds them.",
        columns: [{ header: "Function" }, { header: "Tasks", kind: "number" }, { header: "Expert questions", kind: "number" }, { header: "Reviews", kind: "number" }, { header: "Total", kind: "number" }, { header: "Held by", width: 40 }],
        rows: d.work.map((w) => [w.fn, w.counts.tasks, w.counts.sme, w.counts.reviews, w.total, w.people.join(", ")]),
      },
      {
        key: "replies",
        title: "Expert reply time by function",
        how: "Median days from sending an expert question to its answer.",
        columns: [{ header: "Function" }, { header: "Median days", kind: "number" }, { header: "Answered", kind: "number" }],
        rows: d.replies.map((r) => [r.fn, r.median_days, r.answered]),
      },
    ];
  }
  if (view === "library") {
    const d = libraryInsights(db, now);
    // The tiles read the same figures the page hands its Library view.
    const p = libraryReviewProgress(db);
    const progress = libraryProgress(d.health);
    return [
      {
        key: "headline",
        title: "Headline numbers",
        how: "The tiles at the top of Library. Approved is the share of entries that can be used without changes. Review overdue is empty until an approved entry has a review date.",
        columns: [{ header: "Number" }, { header: "Value", kind: "number" }],
        rows: [
          ["Library entries", d.health.total],
          [`Of the top ${p.top.size} entries, reviewed`, p.top.reviewed],
          ["To review", p.toReview],
          ["Approved (%)", progress.total ? Math.round((p.approved / progress.total) * 100) : null],
          ["Can be used without changes", p.approved],
          ["Review overdue", d.with_due ? d.overdue : null],
          ["No owner", d.health.total - d.health.owned],
        ],
      },
      {
        key: "topics",
        title: "Trust by topic",
        how: "Usable entries per topic. Stale and set-aside entries are left out.",
        columns: [{ header: "Topic" }, { header: "Approved", kind: "number" }, { header: "In review", kind: "number" }, { header: "Not reviewed", kind: "number" }, { header: "Total", kind: "number" }],
        rows: d.topics.map((t) => [t.topic === "_other" ? "Other topics" : topicLabel(t.topic), t.counts.approved, t.counts.review, t.counts.unreviewed, t.total]),
      },
      {
        key: "reviews-due",
        title: "Reviews coming due",
        how: "Approved entries by the month their review date falls in.",
        columns: [{ header: "Month" }, { header: "Entries", kind: "number" }],
        rows: d.due.map((m) => [m.label, m.count]),
      },
      {
        key: "most-used",
        title: "Most used answers",
        how: "How often each entry has gone out, in Responsive and in bids sent since, and how many bids it went out in were won or lost.",
        columns: [{ header: "Entry", width: 48 }, { header: "Topic" }, { header: "Trust" }, { header: "Times used", kind: "number" }, { header: "Won", kind: "number" }, { header: "Lost", kind: "number" }],
        rows: d.most_used.map((u) => [u.title, u.topic ? topicLabel(u.topic) : null, encode("trust", u.trust_status).label, u.usage_count, u.signal.won, u.signal.lost]),
      },
      {
        key: "gaps",
        title: "Questions the library could not answer",
        how: "Questions drafting found no usable source for, or a reviewer sent back for one, by subject area.",
        columns: [{ header: "Subject area" }, { header: "Questions", kind: "number" }, { header: "Covered by" }],
        rows: d.gaps.map((g) => [g.domain ? topicLabel(g.domain) : "No subject area", g.count, g.domain ? (g.covered_by ?? "Nobody covers it") : null]),
      },
    ];
  }
  const d = dataToFix(db, now);
  return d.groups.map((g) => ({
    key: g.key,
    title: g.title,
    how: g.why,
    columns: [{ header: "RFP", width: 40 }, { header: "Deadline", kind: "date" }, { header: "Days ago", kind: "number" }, { header: "Deal owner", width: 24 }],
    rows: g.rows.map((r) => [r.rfp, day(r.due, r.due_zone), r.days_past, r.owner]),
  }));
}

/** One row per RFP the numbers are built from: every RFP but practice ones and duplicates. */
export function everyRfpSheet(db: Db, f: InsightsFilter = NO_FILTER): Sheet {
  // D-327: Company and Writer pick the rows; Period does not, since every RFP is listed whatever its result.
  const { ids } = scopeOf(db, f);
  const rfps = db
    .select()
    .from(rfp_opportunities)
    .where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all()
    .filter((r) => !ids || ids.has(r.rfp_id));
  const names = peopleNames(db);
  const latest = latestOutcomes(db);
  const counted = countedOutcomes(db);
  // A person no longer on the people list is said so, never shown as an id.
  const name = (id: string | null | undefined) => (id ? (names.get(id) ?? "Not on the people list") : null);
  return {
    key: "rfps",
    title: "Every RFP",
    how: "Every RFP the Insights numbers are built from. Practice RFPs and duplicates are left out. The win rate counts a result only when Signet and the CRM agree.",
    columns: [
      { header: "RFP", width: 40 },
      { header: "Issuer", width: 28 },
      { header: "Stage" },
      { header: "Deadline", kind: "date" },
      { header: "Deal owner", width: 22 },
      { header: "Writers", width: 26 },
      { header: "Lead", width: 22 },
      { header: "Estimated value", kind: "usd" },
      { header: "Result" },
      { header: "Counted in win rate" },
    ],
    rows: rfps
      .map((r): Cell[] => {
        const o = latest.get(r.rfp_id)?.final_outcome;
        return [
          rfpShortName(r),
          r.issuer_name,
          label(r.lifecycle_state),
          day(r.submission_deadline, r.submission_timezone),
          name(r.opportunity_owner_id),
          r.proposal_writer_ids.map((id) => name(id)).join(", ") || null,
          name(r.rfp_lead_id),
          typeof r.estimated_total_value_usd === "number" ? r.estimated_total_value_usd : null,
          o && o !== "unknown" ? label(o) : null,
          counted.has(r.rfp_id) ? "Yes" : "No",
        ];
      })
      .sort((a, b) => String(b[3] ?? "").localeCompare(String(a[3] ?? ""))),
  };
}

const FORMAT: Partial<Record<Kind, string>> = { usd: '"$"#,##0', percent: "0%", number: "#,##0" };

/** Excel allows 31 characters and none of []:*?/\ in a sheet name; names must also differ. */
function sheetName(title: string, taken: Set<string>): string {
  // Excel also refuses an apostrophe at either end; cut first, then trim, so a cut name never ends in a space.
  const base = title.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").slice(0, 31).replace(/^[\s']+|[\s']+$/g, "");
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - String(i).length - 1)} ${i}`;
  taken.add(name.toLowerCase());
  return name;
}

/** The first row of every sheet: what was read, when, and when the CRM last synced, so a copy says how old it is. */
export function readLine(view: string, now: Date, crmAt: string | null, filter: string | null = null): string {
  // The team's clock (D-164), named, so a copy read elsewhere says which clock.
  // D-359: the zone by name; a saved copy always carries its year.
  const at = (d: Date) => `${new Intl.DateTimeFormat("en-US", { timeZone: teamZone(), month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d)} ${zoneWords(teamZone(), d)}`;
  return [`Signet Insights · ${view}`, filter, `Read ${at(now)}`, crmAt ? `CRM synced ${at(new Date(crmAt))}` : null].filter(Boolean).join(" · ");
}

function addSheet(wb: ExcelJS.Workbook, s: Sheet, taken: Set<string>, first: string) {
  const ws = wb.addWorksheet(sheetName(s.title, taken));
  ws.columns = s.columns.map((c) => ({ width: c.width ?? (c.kind && c.kind !== "text" ? 16 : 30), style: FORMAT[c.kind ?? "text"] ? { numFmt: FORMAT[c.kind ?? "text"] } : {} }));
  ws.addRow([first]).font = { italic: true };
  ws.addRow(s.columns.map((c) => c.header)).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 2 }];
  for (const r of s.rows) ws.addRow(r);
  if (s.rows.length === 0) ws.addRow(["Nothing to show."]);
}

export interface WorkbookFor {
  view: ExportView;
  /** When the CRM last synced, for the first row; null before the first sync. */
  crmAt: string | null;
  /** "summary": every card and how each was counted; "rows": every RFP; else one card's key. */
  part: "summary" | "rows" | string;
  /** D-327: the filter row's choices; the file follows them and says so. */
  filter?: InsightsFilter;
}

/** The filter as the file name carries it (Design MUST 7): "UAS 12 months", or nothing with no filter. */
function nameTag(db: Db, f: InsightsFilter): string {
  if (!isFiltered(f)) return "";
  const writer = f.writer ? (f.writer === "none" ? "No writer" : (peopleNames(db).get(f.writer) ?? "")) : "";
  return [f.company ? companyLabel(f.company) : "", f.period === "12m" ? "12 months" : f.period === "quarter" ? "This quarter" : "", writer].filter(Boolean).join(" ");
}

/** The workbook and its file name, or null when the card named is not on the view. */
export async function insightsWorkbook(db: Db, want: WorkbookFor, now = new Date()): Promise<{ buffer: Buffer; name: string } | null> {
  const f = want.view === "leadership" || want.view === "team" ? (want.filter ?? NO_FILTER) : NO_FILTER;
  const tag = nameTag(db, f);
  const stamp = tag ? `${tag} - ${dayInZone(now, teamZone())}` : dayInZone(now, teamZone());
  const view = VIEW_WORDS[want.view];
  let sheets: Sheet[];
  let name: string;
  if (want.part === "rows") {
    sheets = [everyRfpSheet(db, f)];
    name = `Signet Insights - Every RFP - ${stamp}.xlsx`;
  } else {
    const all = viewSheets(db, want.view, now, f);
    if (want.part === "summary") {
      sheets = all;
      name = `Signet Insights - ${view} - ${stamp}.xlsx`;
    } else {
      const one = all.find((s) => s.key === want.part);
      if (!one) return null;
      sheets = [one];
      name = `Signet Insights - ${view} - ${one.title} - ${stamp}.xlsx`;
    }
  }
  const wb = new ExcelJS.Workbook();
  wb.created = now;
  const taken = new Set<string>();
  const first = readLine(want.part === "rows" ? "Every RFP" : view, now, want.crmAt, isFiltered(f) ? filterWords(db, f) : null);
  for (const s of sheets) addSheet(wb, s, taken, first);
  addSheet(
    wb,
    {
      key: "how",
      title: "How each number is counted",
      how: "",
      columns: [{ header: "Sheet", width: 34 }, { header: "How it is counted", width: 100 }],
      rows: sheets.map((s): Cell[] => [s.title, s.how]),
    },
    taken,
    first,
  );
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), name: name.replace(/[\\/:*?"<>|]+/g, " ") };
}
