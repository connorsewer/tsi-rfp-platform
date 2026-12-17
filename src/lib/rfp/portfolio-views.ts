import { label } from "@/lib/rfp/labels";
import { shownStageOf, shownStages } from "@/lib/rfp/stages";
import type { HandoffCard, PriorityLevel, RiskLevel } from "@/lib/shell/prioritize";
import { dueWithin } from "./deadline-state";
import { AWAITING_STATES, CLOSED_STATES, isLive as isLiveState } from "./lifecycle";

/**
 * WO-UI-22. The portfolio's views, facts line and CSV. Pure, so the client table and
 * the tests share one definition. The views are the command center's six (rfps-portfolio.md).
 */

export interface PortfolioRow {
  rfp_id: string;
  rfp_name: string;
  short_name: string;
  issuer_name: string;
  solicitation_number: string | null;
  owner_id: string | null;
  lead_id: string | null;
  owner_name: string | null;
  lead_name: string | null;
  lifecycle_state: string;
  support_tier: string | null;
  package_completeness_state: string;
  submission_deadline: string | null;
  submission_timezone: string | null;
  /** The deadline as the package wrote it (with its offset), for the header's clock. */
  deadline_source?: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  /** D-355: the viewer's own RFP (`isPersonsOwn`), so its late marks are blue, as in the header, the rail and Today. */
  mine?: boolean;
  /** Where the next action is done, when it came from Today's acts or open work. */
  next_action_href: string | null;
  /** D-481 step 3: the RFP's open-work lines, from drafting to the send; null before drafting and on older rows. */
  open_count?: number | null;
  /** D-213: who set the next step, when it is a person's own line; null when the app wrote it. */
  next_step_by?: string | null;
  /** When they set it. */
  next_step_at?: string | null;
  /** D-481 step 5: a person's line the RFP no longer shows because its work is done, for the handoff card. */
  next_step_removed?: { text: string; by: string; at: string; due: string | null } | null;
  blocker: string | null;
  work_started_before_decision: boolean;
  open_gate_count: number;
  at_risk_milestone_count: number;
  awaiting_sme_count: number;
  spend_usd: number;
  /** What a queued or running job on this RFP says it's doing. */
  job: string | null;
  priority: PriorityLevel;
  /** Null when there's nothing to say: sent or closed, or no deadline and nothing late (`riskLevel`). */
  schedule: RiskLevel | null;
  handoff: HandoffCard;
}

export { AWAITING_STATES, CLOSED_STATES } from "./lifecycle";
/** Still being worked: the list opens on these, and every work view reads only these. */
export const isLive = (row: Pick<PortfolioRow, "lifecycle_state">) => isLiveState(row.lifecycle_state);

/** `team`: a view of team work (the pursue decision, expert questions), left out while the team features are hidden (D-636). */
export const PORTFOLIO_VIEWS = [
  { key: "all", label: "Live", empty: "No RFP is being worked right now." },
  { key: "due72", label: "Due in 3 days", empty: "Nothing is due in the next 3 days." },
  { key: "pre-decision", label: "Started before decision", empty: "No work has started ahead of a pursuit decision.", team: true },
  { key: "white-glove", label: "White glove", empty: "No pursuit is on the white glove tier." },
  { key: "awaiting-decision", label: "Awaiting decision", empty: "No pursuit decision is waiting.", team: true },
  { key: "awaiting-sme", label: "Awaiting an expert", empty: "No expert question is waiting on an answer.", team: true },
  { key: "awaiting-outcome", label: "Awaiting outcome", empty: "No submitted bid is waiting on an outcome." },
  { key: "closed", label: "Closed", empty: "No RFP is closed yet." },
] as const;

export type PortfolioViewKey = (typeof PORTFOLIO_VIEWS)[number]["key"];
export const PORTFOLIO_VIEW_KEYS = PORTFOLIO_VIEWS.map((v) => v.key) as unknown as readonly PortfolioViewKey[];

export function inView(row: PortfolioRow, view: PortfolioViewKey, now: Date): boolean {
  if (view === "awaiting-outcome") return AWAITING_STATES.has(row.lifecycle_state);
  if (view === "closed") return CLOSED_STATES.has(row.lifecycle_state);
  if (!isLive(row)) return false;
  switch (view) {
    case "due72": {
      // D-332: late is never due soon (X-16); the Live list shows a late RFP with its mark.
      return dueWithin(row.submission_deadline, row.submission_timezone, now, 72);
    }
    case "pre-decision":
      return row.lifecycle_state === "work_started_decision_pending";
    case "white-glove":
      return row.support_tier === "white_glove";
    case "awaiting-decision":
      return row.lifecycle_state === "decision_pending";
    case "awaiting-sme":
      return row.awaiting_sme_count > 0;
    default:
      return true;
  }
}

/** Case-insensitive, every word, over name, issuer and solicitation number. */
export function matchesFilter(row: PortfolioRow, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [row.rfp_name, row.short_name, row.issuer_name, row.solicitation_number].filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * "3 RFPs · 2 in Triage · 1 in Draft": the live count, then each stage in the stage bar's order and
 * words, so the line agrees with the Stage column. Submitted and closed bids are counted once each
 * at the end, so history never buries the work.
 */
export function lifecycleFacts(rows: readonly PortfolioRow[], team: boolean): string {
  const live = rows.filter(isLive);
  const by = new Map<string, number>();
  for (const r of live) by.set(shownStageOf(r.lifecycle_state, team), (by.get(shownStageOf(r.lifecycle_state, team)) ?? 0) + 1);
  const stages = shownStages(team).filter((s) => by.has(s.key)).map((s) => `${by.get(s.key)} in ${s.label}`);
  const awaiting = rows.filter((r) => AWAITING_STATES.has(r.lifecycle_state)).length;
  const closed = rows.filter((r) => CLOSED_STATES.has(r.lifecycle_state)).length;
  return [
    `${live.length} ${live.length === 1 ? "RFP" : "RFPs"}`,
    ...stages,
    ...(awaiting ? [`${awaiting} awaiting outcome`] : []),
    ...(closed ? [`${closed} closed`] : []),
  ].join(" · ");
}

/** Closed and awaiting views read newest first: the bid you just heard back on is at the top. */
export function orderForView(rows: readonly PortfolioRow[], view: PortfolioViewKey): PortfolioRow[] {
  if (view !== "closed" && view !== "awaiting-outcome") return [...rows];
  return [...rows].sort((a, b) => (b.submission_deadline ?? "").localeCompare(a.submission_deadline ?? ""));
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote anything with a comma, quote or newline; a leading = + - @ is prefixed so a spreadsheet won't run it.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const CSV_COLUMNS: Array<[string, (r: PortfolioRow) => unknown]> = [
  ["Priority", (r) => r.priority],
  ["Name", (r) => r.rfp_name],
  ["Issuer", (r) => r.issuer_name],
  ["Solicitation", (r) => r.solicitation_number],
  ["Owner", (r) => r.owner_name ?? "Unassigned"],
  ["Lead", (r) => r.lead_name ?? "Unassigned"],
  ["State", (r) => label(r.lifecycle_state)],
  ["Schedule", (r) => (r.schedule ? SCHEDULE_WORD[r.schedule] : null)],
  ["Tier", (r) => (r.support_tier ? label(r.support_tier) : "None")],
  ["Deadline", (r) => r.submission_deadline],
  ["Timezone", (r) => r.submission_timezone],
  ["Open", (r) => r.open_count ?? null],
  ["Next action", (r) => r.next_action],
  ["Next action due", (r) => r.next_action_due_at],
  ["Blocker", (r) => r.blocker],
  ["Package", (r) => label(r.package_completeness_state)],
  ["Unresolved gates", (r) => r.open_gate_count],
  ["Milestones at risk", (r) => r.at_risk_milestone_count],
  ["Expert questions waiting", (r) => r.awaiting_sme_count],
  ["Model spend USD", (r) => r.spend_usd.toFixed(2)],
];

export function portfolioCsv(rows: readonly PortfolioRow[]): string {
  return [CSV_COLUMNS.map(([h]) => h), ...rows.map((r) => CSV_COLUMNS.map(([, get]) => get(r)))].map((line) => line.map(csvCell).join(",")).join("\r\n");
}

export const SCHEDULE_WORD: Record<RiskLevel, string> = { red: "At risk", amber: "Needs checking", green: "On track" };
