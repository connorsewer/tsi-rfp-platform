import { label } from "@/components/rfp/labels";
import type { HandoffCard, PriorityLevel, RiskLevel } from "@/lib/shell/prioritize";
import { hoursUntil } from "@/lib/shell/prioritize";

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
  next_action: string | null;
  next_action_due_at: string | null;
  /** Where the next action is done, when it came from Today's acts. */
  next_action_href: string | null;
  blocker: string | null;
  work_started_before_decision: boolean;
  open_gate_count: number;
  at_risk_milestone_count: number;
  awaiting_sme_count: number;
  spend_usd: number;
  /** What a queued or running job on this RFP says it's doing. */
  job: string | null;
  priority: PriorityLevel;
  schedule: RiskLevel;
  handoff: HandoffCard;
}

export const PORTFOLIO_VIEWS = [
  { key: "all", label: "All", empty: "No RFP is open yet." },
  { key: "due72", label: "Due in 3 days", empty: "Nothing is due in the next 3 days." },
  { key: "pre-decision", label: "Started before decision", empty: "No work has started ahead of a pursuit decision." },
  { key: "white-glove", label: "White glove", empty: "No pursuit is on the white glove tier." },
  { key: "awaiting-decision", label: "Awaiting decision", empty: "No pursuit decision is waiting." },
  { key: "awaiting-sme", label: "Awaiting SME", empty: "No SME question is waiting on an answer." },
] as const;

export type PortfolioViewKey = (typeof PORTFOLIO_VIEWS)[number]["key"];
export const PORTFOLIO_VIEW_KEYS = PORTFOLIO_VIEWS.map((v) => v.key) as unknown as readonly PortfolioViewKey[];

export function inView(row: PortfolioRow, view: PortfolioViewKey, now: Date): boolean {
  switch (view) {
    case "due72": {
      const hours = hoursUntil(row.submission_deadline, now);
      return hours !== null && hours < 72;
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

/** "3 RFPs · 1 drafting · 2 package acquisition": the count, then each state by size. */
export function lifecycleFacts(rows: readonly PortfolioRow[]): string {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.lifecycle_state, (by.get(r.lifecycle_state) ?? 0) + 1);
  const states = [...by.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${n} ${label(s).toLowerCase()}`);
  return [`${rows.length} ${rows.length === 1 ? "RFP" : "RFPs"}`, ...states].join(" · ");
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote anything with a comma, quote or newline; a leading = + - @ is prefixed so a spreadsheet won't run it.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const CSV_COLUMNS: Array<[string, (r: PortfolioRow) => unknown]> = [
  ["Priority", (r) => r.priority],
  ["Name", (r) => r.rfp_name],
  ["Issuer", (r) => r.issuer_name],
  ["Solicitation", (r) => r.solicitation_number],
  ["Owner", (r) => r.owner_name ?? "Unassigned"],
  ["Lead", (r) => r.lead_name ?? "Unassigned"],
  ["State", (r) => label(r.lifecycle_state)],
  ["Schedule", (r) => SCHEDULE_WORD[r.schedule]],
  ["Tier", (r) => (r.support_tier ? label(r.support_tier) : "None")],
  ["Deadline", (r) => r.submission_deadline],
  ["Timezone", (r) => r.submission_timezone],
  ["Next action", (r) => r.next_action],
  ["Next action due", (r) => r.next_action_due_at],
  ["Blocker", (r) => r.blocker],
  ["Package", (r) => label(r.package_completeness_state)],
  ["Unresolved gates", (r) => r.open_gate_count],
  ["Milestones at risk", (r) => r.at_risk_milestone_count],
  ["SME questions waiting", (r) => r.awaiting_sme_count],
  ["Model spend USD", (r) => r.spend_usd.toFixed(2)],
];

export function portfolioCsv(rows: readonly PortfolioRow[]): string {
  return [CSV_COLUMNS.map(([h]) => h), ...rows.map((r) => CSV_COLUMNS.map(([, get]) => get(r)))].map((line) => line.map(csvCell).join(",")).join("\r\n");
}

export const SCHEDULE_WORD: Record<RiskLevel, string> = { red: "At risk", amber: "Watch", green: "On track" };
