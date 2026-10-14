import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { readInstant, validZone } from "@/lib/time/zone";
import { shownZone } from "@/lib/time/request-zone";
import { isPast } from "@/lib/rfp/dates";
import { DONE_STATES, isAwaiting, isClosed } from "@/lib/rfp/lifecycle";

/**
 * Command-center ordering, risk level and handoff card. Pure functions, no db.
 * Spec: vault 08_UX/04_Command_Center.md (default prioritization, active-RFP row),
 * BR-020 (the handoff record), WO-command-center items 3 and 5.
 */

export interface Prioritizable {
  submission_deadline: string | null;
  blocker: string | null;
  lifecycle_state: string;
  /** Signals the shell could not compute before the extract/decide/plan modules landed. */
  open_gate_count?: number;
  at_risk_milestone_count?: number;
  awaiting_sme_count?: number;
  work_started_before_decision?: boolean;
  package_completeness_state?: string;
  /** The RFP's next act and when it's due, which the schedule reads for an overdue step. */
  next_action?: string | null;
  next_action_due_at?: string | null;
}

const STATE_ORDER = new Map<string, number>(RFP_LIFECYCLE_STATE.map((s, i) => [s, i]));

/** Hours until an ISO instant. Negative when it has passed, null when there is no date. */
export function hoursUntil(iso: string | null, now: Date = new Date()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return (t - now.getTime()) / 3_600_000;
}

/**
 * The eight levels from the spec, in order. A row sits at its most severe level;
 * level 8 is the resting state. Level 7 is never reached in the demo — nothing
 * writes to the CRM or to an external content system, so there is no integration
 * exception to raise. It stays in the list so the order stays the spec's order.
 * `short` is the word that fits the portfolio's priority cell (audit P-02).
 */
export const PRIORITY_LEVELS = [
  { level: 1, label: "Deadline risk", short: "Deadline", explain: "Submission deadline inside 72 hours, or already past." },
  { level: 2, label: "Overdue decision with active work", short: "Early work", explain: "Work started before the pursuit decision and the decision is still open." },
  { level: 3, label: "Blocker", short: "Blocker", explain: "A package or access blocker is recorded." },
  { level: 4, label: "Unresolved gate", short: "Open gate", explain: "At least one requirement gate is still unresolved." },
  { level: 5, label: "Authorization or receipt risk", short: "Submit risk", explain: "Ready to submit or submitted, waiting on authorization or a receipt." },
  { level: 6, label: "Milestone or reviewer delay", short: "Delay", explain: "A milestone is at risk, or an expert question is awaiting a response." },
  { level: 7, label: "Integration or content exception", short: "Exception", explain: "Not raised in the demo: nothing writes to the CRM or an external content system." },
  { level: 8, label: "Informational", short: "Routine", explain: "No priority signal. Ordered by deadline, then by process order." },
] as const;

export type PriorityLevel = (typeof PRIORITY_LEVELS)[number]["level"];

/** Shown in the tooltip on the priority column header, so the order is never an unexplained score. */
export const PRIORITY_FORMULA =
  "Ordered by: deadline risk, then overdue decision with active work, then blockers, then unresolved gates, then authorization or receipt risk, then milestone or reviewer delay, then integration exceptions, then informational. Ties break on the nearest deadline, then on process order.";

const BEFORE_DRAFTING = new Set<string>(RFP_LIFECYCLE_STATE.slice(0, STATE_ORDER.get("drafting") ?? 0));
/** A deadline stops being a risk once the bid is in or closed; a passed bid is closed too. */
const PAST_DEADLINE_RISK = DONE_STATES;

export function priorityLevel(row: Prioritizable, now: Date = new Date()): PriorityLevel {
  const hours = hoursUntil(row.submission_deadline, now);
  if (hours !== null && hours < 72 && !PAST_DEADLINE_RISK.has(row.lifecycle_state)) return 1;
  if (row.work_started_before_decision && (row.lifecycle_state === "decision_pending" || row.lifecycle_state === "work_started_decision_pending")) return 2;
  if (row.blocker || row.package_completeness_state === "blocked_access") return 3;
  if ((row.open_gate_count ?? 0) > 0) return 4;
  if (row.lifecycle_state === "submission_ready" || row.lifecycle_state === "submitted") return 5;
  if ((row.at_risk_milestone_count ?? 0) > 0 || (row.awaiting_sme_count ?? 0) > 0) return 6;
  return 8;
}

export function comparePriority(a: Prioritizable, b: Prioritizable, now: Date = new Date()): number {
  const la = priorityLevel(a, now);
  const lb = priorityLevel(b, now);
  if (la !== lb) return la - lb;

  const da = a.submission_deadline;
  const db = b.submission_deadline;
  if (da !== db) {
    if (!da) return 1;
    if (!db) return -1;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  return (STATE_ORDER.get(a.lifecycle_state) ?? 99) - (STATE_ORDER.get(b.lifecycle_state) ?? 99);
}

export function prioritize<T extends Prioritizable>(rows: readonly T[], now: Date = new Date()): T[] {
  return [...rows].sort((a, b) => comparePriority(a, b, now));
}

// ------------------------------------------------------------- risk level

export type RiskLevel = "red" | "amber" | "green";

/**
 * The Schedule word (UI polish M1: "On track" must be true). Red: the deadline has passed, or it is
 * inside 72 hours and drafting has not started. Amber: the next act is overdue, a milestone is at
 * risk or missed, a gate is open or a blocker is recorded. Green: a deadline is set and none of
 * those holds. Null: nothing to say, because the bid is sent or closed, or because there is no
 * deadline to be on track for and nothing is late. A derived value, never a model score. After a
 * pursue, an undecided gate is a condition on the Submit checklist with no due date of its own
 * (audit A5-02), so it isn't late and doesn't count here.
 */
export function riskLevel(row: Prioritizable, now: Date = new Date()): RiskLevel | null {
  if (PAST_DEADLINE_RISK.has(row.lifecycle_state)) return null;
  const hours = hoursUntil(row.submission_deadline, now);
  if (hours !== null && (hours < 0 || (hours < 72 && BEFORE_DRAFTING.has(row.lifecycle_state)))) return "red";
  // Overdue as the Next action cell says it ("Past due today", "Overdue by 18 days").
  const late = !!row.next_action && isPast(row.next_action_due_at ?? null, now);
  if (late || row.blocker || (row.open_gate_count ?? 0) > 0 || (row.at_risk_milestone_count ?? 0) > 0) return "amber";
  return hours === null ? null : "green";
}

export const RISK_EXPLAIN: Record<RiskLevel, string> = {
  red: "The deadline has passed, or it is inside 72 hours and drafting has not started.",
  amber: "The next step is overdue, a milestone is at risk, a gate is unresolved or a blocker is recorded.",
  green: "Nothing is overdue, at risk, unresolved or blocked before the deadline.",
};

// ----------------------------------------------------------- handoff card

export interface HandoffSubject extends Prioritizable {
  rfp_name: string;
  issuer_name: string;
  owner_name: string | null;
  lead_name: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  submission_timezone?: string | null;
}

export interface HandoffCard {
  where: string;
  who: string;
  next: string;
  blocked: string;
  /** The four sentences, one per line. What "Copy as text" puts on the clipboard. */
  text: string;
}

function stateWords(state: string): string {
  const words = state.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The deadline's own zone is often a label a human typed ("CST", "MT"), not an
 * IANA name. When it names a zone, convert; when it does not, show the viewer's clock
 * and say which label the source used rather than printing one clock under another's label.
 */
function dayAndTime(iso: string | null, timezone?: string | null): string {
  if (!iso) return "no date set";
  const d = readInstant(iso, timezone);
  if (!d) return iso;
  const parts = { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const;
  const zone = validZone(timezone);
  if (zone) return `${d.toLocaleString("en-US", { ...parts, timeZone: zone })} (${timezone})`;
  const tsi = d.toLocaleString("en-US", { ...parts, timeZone: shownZone() });
  return timezone ? `${tsi}, given as ${timezone}` : tsi;
}

/**
 * The four questions a backup person must be able to answer (plan §2b.8), in plain
 * sentences rather than chips, so the answer survives being pasted into a message.
 */
export function handoffCard(row: HandoffSubject, now: Date = new Date()): HandoffCard {
  const hours = hoursUntil(row.submission_deadline, now);
  const deadline = row.submission_deadline
    ? `The submission deadline is ${dayAndTime(row.submission_deadline, row.submission_timezone)}${
        hours === null ? "" : hours < 0 ? ", which has passed" : hours < 72 ? `, about ${Math.round(hours)} hours away` : `, about ${Math.round(hours / 24)} days away`
      }.`
    : "No submission deadline has been extracted yet.";

  const where = `${row.rfp_name} for ${row.issuer_name} is at ${stateWords(row.lifecycle_state).toLowerCase()}. ${deadline}`;
  const who = row.owner_name
    ? `${row.owner_name} owns it${row.lead_name ? `, with ${row.lead_name} as RFP lead` : ", and no RFP lead is assigned"}.`
    : `No owner is assigned${row.lead_name ? `, though ${row.lead_name} is the RFP lead` : " and no RFP lead is assigned"}. Assign one from the RFP header or the RFPs list.`;
  const next = isClosed(row.lifecycle_state)
    ? "It's closed. Nothing is left to do."
    : isAwaiting(row.lifecycle_state) && !row.next_action
    ? "Nothing is left to do on it but record the outcome."
    : row.next_action
    ? `Next: ${row.next_action} (${row.next_action_due_at ? `due ${dayAndTime(row.next_action_due_at)}` : "no due date set"}).`
    : "No next action is recorded. Set one from the RFP header so the queue can order this row.";
  const blocked = row.blocker
    ? `Blocked: ${row.blocker}.`
    : (row.open_gate_count ?? 0) > 0
      ? `Nothing is blocked, but ${row.open_gate_count} requirement ${row.open_gate_count === 1 ? "gate is" : "gates are"} unresolved.`
      : "Nothing is blocked.";

  return { where, who, next, blocked, text: [where, who, next, blocked].join("\n") };
}
