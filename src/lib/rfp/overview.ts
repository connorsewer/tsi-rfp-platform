import { asksLive } from "./deadline-state";
import { liveReceipts } from "@/lib/export/receipts";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { fieldRow, settledField, settledValue } from "@/lib/extract/field-value";
import type { Db } from "@/lib/domain/db";
import {
  ai_runs,
  package_items,
  proposed_changes,
  requirement_gates,
  requirements,
  response_items,
  source_references,
  workflow_events,
  zoho_rfp_records,
} from "@/lib/domain/schema";
import { latestPackage } from "@/lib/decide/context";
import { factorLines, readableLocator } from "@/lib/decide/decision-view";
import { goNoGoSummary, type GoNoGoSummary } from "@/lib/decide/go-no-go";
import { planFor } from "@/lib/decide/plan";
import { latestTierRecommendation, tierHistory } from "@/lib/decide/tier";
import { latestWinThemes } from "@/lib/decide/win-themes";
import { bandFor, type Band } from "@/lib/draft/confidence";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { responseRead } from "@/lib/export/response-read";
import { actorLabel, whoActedOn } from "@/lib/activity/actor-kind";
import { eventLabel } from "@/lib/activity/events";
import { count } from "@/lib/format/count";
import { monthDay, weekdayMonthDay } from "@/lib/format/date";
import { usd, usdCompact } from "@/lib/format/money";
import { openAddendumAnswers } from "@/lib/rfp/addendum-answers";
import { openSuggestions, lastSuggested } from "@/lib/rfp/buyer-suggestions";
import { crmLine } from "@/lib/rfp/crm-tracked";
import { rfpFrame, type RfpFrame } from "@/lib/rfp/frame";
import { label } from "@/lib/rfp/labels";
import { CLOSED_STATES, DONE_STATES } from "@/lib/rfp/lifecycle";
import { currentStage, shownStageKey, STAGES, stageLabel, stageOfState, type StageKey } from "@/lib/rfp/stages";
import { shownHref } from "@/lib/shell/team-features";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { closedHow, labelInSentence } from "@/lib/rfp/state-words";
import { actorName } from "@/lib/shell/people";
import { clipAtWord } from "@/lib/text/clip";
import { daysLeft, dayInZone, teamZone } from "@/lib/time/zone";
import { compareActs, isMyMove, rfpActs, type Act, type ActGroup } from "@/lib/today/acts";
import { peopleViewer } from "@/lib/today/viewer";
import { peopleNames } from "@/lib/people/roster";
import { keyDates } from "@/lib/rfp/key-dates";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-193. The RFP Overview: the record read for someone walking in cold (leadership first), in the
 * order they ask. What is this opportunity, what the analysis says, how far along it is, what the
 * system noticed, what is next and what is done. It composes reads the app already keeps (the frame,
 * the decision package, the go/no-go summary, the plan, the answers, Activity) and writes nothing.
 * No model call: every system line is what an earlier run stored. Each part is null or empty when it
 * has nothing to say, so the page draws only what holds something.
 */

/** At most this many findings and open acts, so the page stays calm. */
const FINDINGS_SHOWN = 3;
const NEXT_SHOWN = 5;
const DONE_SHOWN = 6;

/** The milestones Done lists, in the words Activity uses. A first draft counts once. */
const MILESTONE_EVENTS = [
  "package.inventory_recorded",
  "portal_checklist.attested",
  "decision_package.generated",
  "bid_decision.recorded",
  "bid_decision.revised",
  "support_tier.assigned",
  "support_tier.overridden",
  "project_plan.generated",
  "kickoff.answers_recorded",
  "kickoff.waived",
  "response_item.drafted",
  "final_qa.signed_off",
  "submission.authorized",
  "submission.receipt_recorded",
  "outcome.recorded",
  "outcome.debrief_recorded",
] as const;

/**
 * Where AI spend went, by the stage whose work the task is. Ask, the judge and anything newer go to
 * the stage the RFP was in when the run happened.
 */
const TASK_STAGE: Record<string, StageKey> = {
  "AI-TASK-002": "triage",
  "AI-TASK-003": "triage",
  "AI-TASK-004": "triage",
  "AI-TASK-005": "triage",
  "AI-TASK-006": "triage",
  "AI-TASK-033": "triage",
  "AI-TASK-039": "triage",
  "AI-TASK-048": "triage",
  "AI-TASK-007": "plan",
  "AI-TASK-008": "plan",
  "AI-TASK-009": "draft",
  "AI-TASK-013": "draft",
  "AI-TASK-014": "draft",
  "AI-TASK-029": "draft",
  "AI-TASK-034": "draft",
  "AI-TASK-040": "draft",
  "AI-TASK-041": "draft",
  "AI-TASK-046": "draft",
  "AI-TASK-047": "draft",
  "AI-TASK-011": "review",
  "AI-TASK-016": "review",
  "AI-TASK-017": "review",
  "AI-TASK-032": "review",
  "AI-TASK-028": "debrief",
};

export interface BriefFact {
  label: string;
  value: string;
  sub: string | null;
}

export interface OverviewBrief {
  issuer: string;
  /** "RFP · Healthcare": the type and the line of business. */
  kind: string;
  /** The CRM record's number and status, when the RFP has one. */
  crm: string | null;
  /** The buyer's own scope sentence, with where it came from. Outside text: drawn marked, never as the app's words. */
  scope: { text: string; file: string | null; locator: string | null; ev: string | null } | null;
  facts: BriefFact[];
}

export interface OverviewVerdict {
  /**
   * The one figure-size word is a person's: the recorded decision, the outcome once closed, or
   * "Not yet recorded". Never a system suggestion.
   */
  word: string;
  /** Who recorded it and when, as a sentence fragment. */
  by: string | null;
  /** The person who recorded it, for the avatar that signs it (D-206). Null for "Not yet recorded" and a close by hand. */
  signer: { id: string; name: string } | null;
  /** The system's recommendation beside it. `pending`: nobody has decided yet, so it is drawn dashed (DESIGN.md :312). */
  system: { says: string; pending: boolean; confidence: number; band: Band } | null;
  /** The package's executive summary, two or three sentences. The system's read. */
  read: string | null;
}

export interface Measure {
  key: string;
  figure: string;
  /** "/ 62" after the figure. */
  of: string | null;
  label: string;
  sub: string | null;
  href: string;
  /** The link's name, "18 of 62 questions done". */
  aria: string;
}

export interface SpendPart {
  stage: string;
  usd: number;
}

export interface RunTick {
  at: number;
  label: string;
  /** The planned day in words, "Oct 27". */
  when: string;
  /** Planned on or after today: the first of these is "Next". */
  ahead: boolean;
}

export interface RunChart {
  /** Day 0 is the day the RFP came in; `days` is the last day drawn. Every x is a day index. */
  start: string;
  days: number;
  today: number | null;
  /** The start day in words, the axis's left end. */
  startWhen: string;
  /** The plan's milestones by day. The due date is `due`, not a tick. */
  ticks: RunTick[];
  /** The due day and its words; `late` counts the days past it while the RFP is open. */
  due: { at: number; when: string; late: number } | null;
  /** The day a closed RFP's lines end. */
  ended: number | null;
  /** The day the submission receipt was recorded, for "Submitted Oct 28". */
  submitted: { at: number; when: string } | null;
  drafted: Array<[number, number]>;
  /** D-480: questions done, drawn from the day drafting started, flat at zero until the first is done. */
  done: Array<[number, number]>;
  total: number;
  pace: { from: number; to: number; when: string } | null;
  /** The one sentence over the chart; it is also the chart's accessible text. */
  sentence: string;
  /** The first clause, set bold. */
  lead: string;
}

export interface Dimension {
  key: "eligibility" | "attractiveness" | "delivery" | "risk";
  name: string;
  level: string | null;
  /** The gate verdict chip, on Eligibility only: the one governance hue on the page. */
  gate: { family: "supports" | "unverified" | "contradicts"; text: string } | null;
  reason: string | null;
  /** The judge's score out of 5, as Decision draws it. */
  score: number | null;
}

export interface OverviewAnalysis {
  /** When the package was made, and whether fields or gates moved since. */
  made_at: string;
  stale: boolean;
  dimensions: Dimension[];
  fit: Array<{ label: string; value: string; share: number | null }>;
  tier: { assigned: string | null; by: string | null; suggested: string | null; why: string | null } | null;
  themes: string[];
}

export interface Finding {
  /** Short and stable while the finding stands: what "Ask about this" pins (`read:1`, `consistency`, …). */
  key: string;
  text: string;
  sources: string[];
  at: string | null;
  href: string;
  /** What "Open" opens, in the stage bar's words. */
  where: string;
}

export interface NextItem {
  id: string;
  group: ActGroup;
  when: string;
  /** Overdue or due today: neutral bold. */
  now: boolean;
  title: string;
  detail: string | null;
  where: string;
  href: string;
  /** The viewer's own act: the blue dot. */
  yours: boolean;
}

export interface DoneItem {
  sequence: number;
  what: string;
  who: string;
  /** A person's act: who, for their avatar (D-206). Null for the system's. */
  actorId: string | null;
  at: string;
  href: string;
}

export interface RfpOverview {
  rfp_id: string;
  name: string;
  closed: boolean;
  stage: StageKey;
  brief: OverviewBrief;
  verdict: OverviewVerdict;
  measures: Measure[];
  spend: { usd: number; runs: number; parts: SpendPart[] };
  run: RunChart | null;
  analysis: OverviewAnalysis | null;
  noticed: Finding[];
  next: { items: NextItem[]; more: number; waiting: string | null };
  done: DoneItem[];
  /** When the bid decision was recorded, by its event (the record's own time can be the import's). */
  decidedAt: string | null;
}

export interface OverviewOptions {
  /** The frame the page already read (`rfpFrameForPage`), so it isn't read twice. */
  frame?: RfpFrame;
  /** The viewer's own open acts: the ones Next up marks as theirs. */
  yours?: ReadonlyArray<Pick<Act, "id" | "rfpId" | "group" | "mine">>;
  now?: Date;
}

type Event = typeof workflow_events.$inferSelect;

const sentences = (text: string, n: number): string => {
  const parts = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+(?:["”’)]+)?|[^.!?]+$/g) ?? [];
  return parts.slice(0, n).join(" ").trim();
};
const lower = (v: string | null | undefined) => labelInSentence(v);
const dayIndex = (start: string, day: string) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS);

/** The Overview as the records stand now. Null for an RFP that isn't there. */
export function rfpOverview(db: Db, rfp_id: string, opts: OverviewOptions = {}): RfpOverview | null {
  const frame = opts.frame ?? rfpFrame(db, rfp_id);
  if (!frame) return null;
  const now = opts.now ?? new Date();
  const { rfp, facts } = frame;
  const closed = CLOSED_STATES.has(rfp.lifecycle_state);
  const roster = peopleNames(db);
  const who = (id: string | null | undefined) => actorName(id, roster);
  const events = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).orderBy(asc(workflow_events.sequence)).all();
  const pkg = latestPackage(db, rfp_id);
  const summary = goNoGoSummary(db, rfp_id, now);
  const root = `/rfps/${rfp_id}`;
  const stage = currentStage(facts);

  // In written order: a sum of fractions can differ in its last digit by order, and Ask sends the figure as it is (D-654).
  const runs = db.select({ task_id: ai_runs.task_id, cost: ai_runs.cost_usd, at: ai_runs.generated_at }).from(ai_runs).where(eq(ai_runs.rfp_id, rfp_id)).orderBy(sql`${ai_runs}.rowid`).all();
  const starts = stageStarts(rfp.created_at, events);
  const spend = spendByStage(runs, starts);
  const team = teamFeaturesOn();
  const shown = <T extends { href: string }>(xs: T[]) => xs.filter((x) => shownHref(x.href, team) !== null);

  return {
    rfp_id,
    name: rfp.rfp_name,
    closed,
    stage,
    brief: brief(db, frame),
    verdict: verdict(db, frame, pkg, events, who),
    measures: shown(measures(db, frame, spend, now)),
    spend,
    run: runChart(db, frame, events, starts, now),
    analysis: analysis(db, frame, pkg, summary, who),
    noticed: closed ? [] : shown(noticed(db, frame, now)),
    next: closed ? { items: [], more: 0, waiting: null } : nextUp(db, frame, opts.yours ?? [], now, roster),
    done: done(db, events, root, roster),
    decidedAt: [...events].reverse().find((e) => e.event_type === "bid_decision.recorded" || e.event_type === "bid_decision.revised")?.event_at ?? frame.decision?.decided_at ?? null,
  };
}

function brief(db: Db, frame: RfpFrame): OverviewBrief {
  const { rfp } = frame;
  const crm = crmLine(db, rfp.rfp_id);
  const fieldValue = (name: string) => settledField(db, rfp.rfp_id, name);
  const facts: BriefFact[] = [];
  const tcv = db.select({ tcv: zoho_rfp_records.tcv_usd }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp.rfp_id)).get()?.tcv ?? null;
  const annual = rfp.estimated_annual_value_usd;
  const total = rfp.estimated_total_value_usd ?? tcv;
  // Won, the value is the one the header gives, named as what TSI won rather than an estimate.
  if (rfp.lifecycle_state === "won_closed" && total != null) facts.push({ label: "Won", value: usdCompact(total), sub: annual != null ? `${usdCompact(annual)} a year` : "over the term" });
  else if (annual != null) facts.push({ label: "Estimated value", value: `${usdCompact(annual)} a year`, sub: total != null ? `${usdCompact(total)} over the term` : null });
  else if (total != null) facts.push({ label: "Estimated value", value: usdCompact(total), sub: "over the term" });
  const term = fieldValue("contract_term");
  if (term) facts.push({ label: "Term", value: clipAtWord(term, 40), sub: null });
  if (rfp.submission_deadline) {
    const left = daysLeft(rfp.submission_deadline, new Date(), rfp.submission_timezone);
    const closed = CLOSED_STATES.has(rfp.lifecycle_state);
    facts.push({
      label: "Due",
      value: monthDay(rfp.submission_deadline),
      sub: closed || left === null ? null : left < 0 ? `${count(-left, "day")} ago` : left === 0 ? "today" : `${count(left, "day")} left`,
    });
  }
  // X-3: the buyer's dates people look for here, once a person stands behind them (D-259). Found-only ones are Plan's suggestions.
  const closedRfp = CLOSED_STATES.has(rfp.lifecycle_state);
  for (const d of keyDates(db, rfp)) {
    if (closedRfp || !d.at || (d.field !== "questions_deadline" && d.field !== "pre_bid_datetime")) continue;
    facts.push({ label: d.label, value: monthDay(d.at), sub: null });
  }
  const method = rfp.submission_method.length ? rfp.submission_method.map((m) => label(m)).join(", ") : fieldValue("submission_method");
  if (method) facts.push({ label: "Submit by", value: clipAtWord(method, 40), sub: null });
  return {
    issuer: rfp.issuer_name,
    kind: [rfp.rfx_type ? label(rfp.rfx_type) : null, label(rfp.line_of_business)].filter(Boolean).join(" · "),
    crm: crm ? [crm.crm_number, crm.disposition ?? crm.status].filter(Boolean).join(" · ") || null : null,
    scope: scopeSentence(db, rfp.rfp_id),
    facts,
  };
}

/**
 * The buyer's own words for what they are buying: the first sentence of the service scope extraction
 * read, with the page it came from. A scope with no page behind it stays out (the citation rule), and so
 * does one the read was not sure of until a person settles it on Fields (D-485).
 */
function scopeSentence(db: Db, rfp_id: string): OverviewBrief["scope"] {
  const f = fieldRow(db, rfp_id, "service_scope");
  const value = settledValue(f);
  if (!f || !value?.trim()) return null;
  const refId = f.source_reference_ids[0];
  const ref = refId ? db.select().from(source_references).where(eq(source_references.source_reference_id, refId)).get() : undefined;
  const file =
    ref?.source_object_type === "package_item"
      ? (db
          .select({ original: package_items.original_filename, display: package_items.normalized_display_name })
          .from(package_items)
          .where(eq(package_items.package_item_id, ref.source_object_id))
          .get() ?? null)
      : null;
  if (!ref && f.status !== "human_confirmed") return null;
  return {
    text: clipAtWord(sentences(value, 1), 320),
    file: file ? (file.original ?? file.display) : null,
    locator: ref ? readableLocator(ref.locator_value) : null,
    ev: ref ? `ref:${ref.source_reference_id}` : null,
  };
}

function verdict(db: Db, frame: RfpFrame, pkg: ReturnType<typeof latestPackage>, events: Event[], who: (id: string | null) => string): OverviewVerdict {
  const { rfp, decision } = frame;
  const read = pkg ? sentences(pkg.executive_summary, 3) || null : null;
  const recEvent = [...events].reverse().find((e) => e.event_type === "bid_decision.recorded" || e.event_type === "bid_decision.revised");
  const decidedAt = recEvent?.event_at ?? decision?.decided_at ?? null;
  const ended = closedHow(rfp.lifecycle_state);
  if (ended && rfp.lifecycle_state !== "no_pursue_closed") {
    const outcome = [...events].reverse().find((e) => e.event_type === "outcome.recorded");
    const system =
      decision && decision.decision === decision.system_recommendation
        ? `Pursued on Signet’s recommendation${decidedAt ? `, ${monthDay(decidedAt)}` : ""}`
        : decision
          ? `Signet recommended ${lower(decision.system_recommendation)}`
          : null;
    return {
      word: ended,
      by: outcome ? `Outcome recorded by ${who(outcome.actor_id)}, ${monthDay(outcome.event_at)}` : frame.closedAt ? `Closed ${monthDay(frame.closedAt)}` : null,
      signer: outcome?.actor_id ? { id: outcome.actor_id, name: who(outcome.actor_id) } : null,
      system: system && pkg ? { says: system, pending: false, confidence: pkg.recommendation_confidence, band: bandFor(pkg.recommendation_confidence) } : null,
      read,
    };
  }
  if (decision) {
    const agrees = decision.decision === decision.system_recommendation;
    return {
      word: label(decision.decision),
      by: `Recorded by ${who(decision.decision_owner_id)}${decidedAt ? `, ${monthDay(decidedAt)}` : ""}`,
      signer: { id: decision.decision_owner_id, name: who(decision.decision_owner_id) },
      system: pkg
        ? {
            says: agrees ? `Signet also recommended ${lower(decision.system_recommendation)}` : `Signet recommended ${lower(decision.system_recommendation)}`,
            pending: false,
            confidence: pkg.recommendation_confidence,
            band: bandFor(pkg.recommendation_confidence),
          }
        : null,
      read,
    };
  }
  const owner = pkg?.required_decision_owner_id && pkg.required_decision_owner_id !== "unassigned" ? pkg.required_decision_owner_id : rfp.opportunity_owner_id;
  return {
    word: "Not yet recorded",
    by: owner ? `${who(owner)} decides` : null,
    signer: null,
    system: pkg ? { says: `Signet suggests ${lower(pkg.recommended_decision)}`, pending: true, confidence: pkg.recommendation_confidence, band: bandFor(pkg.recommendation_confidence) } : null,
    read,
  };
}

function measures(db: Db, frame: RfpFrame, spend: RfpOverview["spend"], now: Date): Measure[] {
  const { rfp, facts, counts } = frame;
  const root = `/rfps/${rfp.rfp_id}`;
  const closed = CLOSED_STATES.has(rfp.lifecycle_state);
  const out: Measure[] = [];
  const n = (x: number) => x.toLocaleString("en-US");

  if (!closed && rfp.submission_deadline) {
    const left = daysLeft(rfp.submission_deadline, now, rfp.submission_timezone);
    if (left !== null && left >= 0)
      out.push({ key: "days", figure: n(left), of: null, label: left === 1 ? "Day left" : "Days left", sub: weekdayMonthDay(rfp.submission_deadline), href: `${root}/plan`, aria: `${count(left, "day")} left to the deadline, ${weekdayMonthDay(rfp.submission_deadline)}` });
  }
  if (closed) {
    const first = liveReceipts(db, { rfp_id: rfp.rfp_id, order: "oldest" })[0];
    const receipt = first && { at: first.submitted_at };
    if (receipt) {
      const days = Math.max(0, Math.round((startOf(receipt.at) - startOf(rfp.created_at)) / DAY_MS));
      out.push({ key: "days", figure: n(days), of: null, label: "Days, intake to submit", sub: `submitted ${monthDay(receipt.at)}`, href: `${root}/timeline`, aria: `${count(days, "day")} from intake to submission` });
    }
  }
  if (facts.questions > 0) {
    out.push({
      key: "done",
      figure: n(facts.done),
      of: `/ ${n(facts.questions)}`,
      label: "Questions done",
      // D-480: what is left, said once; "3 drafted" beside "3 done" said nothing.
      sub: closed ? null : facts.toApprove > 0 ? `${n(facts.toApprove)} to approve` : facts.drafted < facts.questions ? `${n(facts.questions - facts.drafted)} not drafted` : null,
      href: `${root}/review/approve`,
      aria: `${facts.done} of ${count(facts.questions, "question")} done`,
    });
  } else if (counts.requirements > 0) {
    out.push({ key: "requirements", figure: n(counts.requirements), of: null, label: counts.requirements === 1 ? "Requirement" : "Requirements", sub: null, href: `${root}/requirements`, aria: `${count(counts.requirements, "requirement")} read from the files` });
  }
  const matrix = complianceMatrix(db, rfp.rfp_id, now);
  const mandatory = matrix.rows.filter((r) => r.type !== "Document");
  if (mandatory.length) {
    const met = mandatory.filter((r) => r.state === "met").length;
    out.push({
      key: "mandatory",
      figure: n(met),
      of: `/ ${n(mandatory.length)}`,
      label: "Mandatory requirements met",
      sub: met < mandatory.length ? `${n(mandatory.length - met)} open` : null,
      // The list of mandatory rows, on Submit; `submission/matrix` is the spreadsheet download, not a page.
      href: `${root}/submission#s-matrix`,
      aria: `${met} of ${count(mandatory.length, "mandatory requirement")} met`,
    });
  }
  const gates = db
    .select({ d: requirement_gates.final_disposition })
    .from(requirement_gates)
    .where(eq(requirement_gates.rfp_id, rfp.rfp_id))
    .all()
    .filter((g) => g.d !== "not_a_gate");
  if (gates.length) {
    const decided = gates.filter((g) => g.d !== "unresolved").length;
    const conditional = gates.filter((g) => g.d === "exception_approved" || g.d === "equivalent_control_accepted").length;
    out.push({
      key: "gates",
      figure: n(decided),
      of: `/ ${n(gates.length)}`,
      label: "Gates decided",
      sub: conditional ? `${n(conditional)} with a condition` : decided < gates.length ? `${n(gates.length - decided)} open` : null,
      href: `${root}/requirements`,
      aria: `${decided} of ${count(gates.length, "gate")} decided`,
    });
  }
  if (closed) {
    const answered = Number(db.get<{ n: number }>(sql`select count(*) as n from sme_questions where rfp_id = ${rfp.rfp_id} and status = 'answered'`)?.n ?? 0);
    if (answered) out.push({ key: "experts", figure: n(answered), of: null, label: "Expert questions answered", sub: null, href: `${root}/review`, aria: `${count(answered, "expert question")} answered` });
  } else {
    const oldest = db.get<{ at: string | null }>(sql`select min(coalesce(dispatch_approved_at, created_at)) as at from sme_questions where rfp_id = ${rfp.rfp_id} and status not in ('answered', 'withdrawn', 'draft')`)?.at ?? null;
    const age = oldest ? Math.max(0, Math.floor((now.getTime() - Date.parse(oldest)) / DAY_MS)) : null;
    if (counts.sme > 0 || facts.questions > 0)
      out.push({
        key: "experts",
        figure: n(counts.sme),
        of: null,
        label: counts.sme === 1 ? "Expert question open" : "Expert questions open",
        // D-332: past the deadline an open question holds nothing up, so its age stops counting (as on Today).
        sub: counts.sme && !asksLive(rfp, now) ? "the deadline has passed" : counts.sme && age !== null ? `oldest ${count(age, "day")}` : null,
        href: `${root}/review`,
        aria: `${count(counts.sme, "expert question")} open`,
      });
  }
  if (spend.runs > 0)
    out.push({ key: "spend", figure: usd(spend.usd), of: null, label: "AI spend", sub: count(spend.runs, "run"), href: `${root}/timeline?ai=1`, aria: `${usd(spend.usd)} of AI spend over ${count(spend.runs, "run")}` });
  return out;
}

const startOf = (iso: string) => Date.parse(`${dayInZone(new Date(iso), teamZone())}T00:00:00Z`);

/** The day each stage started: the RFP's first day for Triage, then the first state change into each later stage. */
export function stageStarts(created_at: string, events: Pick<Event, "new_state" | "event_at">[]): Map<StageKey, string> {
  const starts = new Map<StageKey, string>([["triage", created_at]]);
  for (const e of events) {
    if (!e.new_state) continue;
    const s = stageOfState(e.new_state);
    if (!starts.has(s)) starts.set(s, e.event_at);
  }
  return starts;
}

/** The stage the RFP was in at `at`: the latest stage that had started by then. */
function stageAt(starts: Map<StageKey, string>, at: string): StageKey {
  let found: StageKey = "triage";
  for (const s of STAGES) {
    const from = starts.get(s.key);
    if (from && from <= at) found = s.key;
  }
  return found;
}

/** AI spend on this RFP, split by stage in the stage bar's order. */
export function spendByStage(runs: Array<{ task_id: string; cost: number | null; at: string }>, starts: Map<StageKey, string>): RfpOverview["spend"] {
  const by = new Map<StageKey, number>();
  let total = 0;
  for (const r of runs) {
    const cost = r.cost ?? 0;
    total += cost;
    const s = TASK_STAGE[r.task_id] ?? stageAt(starts, r.at);
    by.set(s, (by.get(s) ?? 0) + cost);
  }
  return {
    usd: total,
    runs: runs.length,
    parts: STAGES.filter((s) => (by.get(s.key) ?? 0) > 0).map((s) => ({ stage: s.label, usd: by.get(s.key)! })),
  };
}

function runChart(db: Db, frame: RfpFrame, events: Event[], starts: Map<StageKey, string>, now: Date): RunChart | null {
  const { rfp, facts } = frame;
  const zone = teamZone();
  const day = (iso: string) => dayInZone(new Date(iso), zone);
  const closed = CLOSED_STATES.has(rfp.lifecycle_state);
  const start = day(rfp.created_at);
  const todayDay = day(now.toISOString());
  const lastEvent = events.at(-1)?.event_at ?? rfp.created_at;
  const closedDay = closed ? day(frame.closedAt ?? lastEvent) : null;
  const endDay = [rfp.submission_deadline ? day(rfp.submission_deadline) : null, closedDay ?? todayDay].filter((d): d is string => !!d).sort().at(-1)!;
  const days = Math.max(1, dayIndex(start, endDay));
  const at = (iso: string) => Math.max(0, Math.min(days, dayIndex(start, day(iso))));
  const today = closed ? null : Math.min(days, dayIndex(start, todayDay));
  const here = currentStage(facts);

  // The stage is the stage bar's to draw; the sentence names it. The plan's milestones are marks on the axis.
  const { milestones } = planFor(db, rfp.rfp_id);
  const ticks = milestones
    .filter((m) => m.planned_at && m.milestone_type !== "submission")
    .map((m) => ({ at: at(m.planned_at), label: m.title, when: monthDay(m.planned_at), ahead: !closed && day(m.planned_at) >= todayDay }))
    .filter((t, i, all) => t.at > 0 && t.at <= days && all.findIndex((o) => o.at === t.at && o.label === t.label) === i)
    .sort((a, b) => a.at - b.at);
  const deadline = rfp.submission_deadline;
  const receipt = [...events].reverse().find((e) => e.event_type === "submission.receipt_recorded");
  // Sent is never late: the due date passing after the submission is the plan working.
  const late = !closed && deadline && !receipt && !DONE_STATES.has(rfp.lifecycle_state) ? Math.max(0, -(daysLeft(deadline, now, rfp.submission_timezone) ?? 0)) : 0;
  const due = deadline && dayIndex(start, day(deadline)) >= 0 ? { at: at(deadline), when: monthDay(deadline), late } : null;

  // Questions by day: drafted on the first version's day, done on its latest version's approval or the day its slot was filled (D-480).
  const firstDraft = new Map<string, string>();
  for (const r of db
    .select({ requirement_id: response_items.requirement_id, at: sql<string>`min(${response_items.created_at})` })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(and(eq(response_items.rfp_id, rfp.rfp_id), eq(requirements.kind, "question")))
    .groupBy(response_items.requirement_id)
    .all())
    firstDraft.set(r.requirement_id, r.at);
  const { states } = frame;
  // A slot filled with no written answer is drafted the day it was filled.
  for (const s of states) if (s.slotFilled && !firstDraft.has(s.requirement_id) && s.doneAt) firstDraft.set(s.requirement_id, s.doneAt);
  const doneAt = states.flatMap((s) => (s.doneAt ? [s.doneAt] : []));
  const last = closedDay ? dayIndex(start, closedDay) : today;
  const cumulative = (dates: string[]): Array<[number, number]> => {
    const byDay = new Map<number, number>();
    for (const d of dates) byDay.set(at(d), (byDay.get(at(d)) ?? 0) + 1);
    const out: Array<[number, number]> = [];
    let sum = 0;
    for (const x of [...byDay.keys()].sort((a, b) => a - b)) {
      if (!out.length && x > 0) out.push([x, 0]);
      sum += byDay.get(x)!;
      out.push([x, sum]);
    }
    if (out.length && last !== null && out.at(-1)![0] < last) out.push([last, sum]);
    return out;
  };
  const drafted = cumulative([...firstDraft.values()]);
  // Nothing done yet is the news: a flat line at zero from the first draft to today.
  const done = doneAt.length || !drafted.length || last === null ? cumulative(doneAt) : [[drafted[0][0], 0] as [number, number], [Math.max(last, drafted[0][0]), 0] as [number, number]];
  const total = facts.questions;

  // The plan's pace: from the day drafting started to the plan's last review milestone, or to the deadline.
  const draftStart = starts.get("draft") ?? [...firstDraft.values()].sort()[0] ?? null;
  const review = milestones
    .filter((m) => /review|qa|final/i.test(`${m.milestone_type} ${m.title}`) && !m.source_deadline && m.milestone_type !== "submission")
    .map((m) => m.planned_at)
    .sort()
    .at(-1);
  const paceEnd = review ?? deadline;
  const pace = total > 0 && draftStart && paceEnd && at(paceEnd) > at(draftStart) ? { from: at(draftStart), to: at(paceEnd), when: monthDay(paceEnd) } : null;

  const { lead, rest } = runSentence({ frame, closed, here, today, pace, total, done: facts.done, events, starts, now });
  return {
    start,
    days,
    today,
    startWhen: monthDay(rfp.created_at),
    ticks,
    due,
    ended: closedDay ? dayIndex(start, closedDay) : null,
    submitted: receipt ? { at: at(receipt.event_at), when: monthDay(receipt.event_at) } : null,
    drafted,
    done,
    total,
    pace,
    lead,
    sentence: rest ? `${lead} ${rest}` : lead,
  };
}

function runSentence(i: {
  frame: RfpFrame;
  closed: boolean;
  here: StageKey;
  today: number | null;
  pace: RunChart["pace"];
  total: number;
  done: number;
  events: Event[];
  starts: Map<StageKey, string>;
  now: Date;
}): { lead: string; rest: string | null } {
  const { rfp } = i.frame;
  if (i.closed) {
    const receipt = [...i.events].reverse().find((e) => e.event_type === "submission.receipt_recorded");
    if (receipt && rfp.submission_deadline) {
      const early = Math.round((startOf(rfp.submission_deadline) - startOf(receipt.event_at)) / DAY_MS);
      const lead = early > 0 ? `Submitted ${early === 1 ? "a day" : `${early} days`} early.` : early === 0 ? "Submitted on the due day." : `Submitted ${count(-early, "day")} after the due date.`;
      return { lead, rest: i.total > 0 ? (i.done >= i.total ? "Every question was done." : `${i.done} of ${count(i.total, "question")} were done.`) : null };
    }
    const ended = closedHow(rfp.lifecycle_state) ?? "Closed";
    return { lead: `${ended}${i.frame.closedAt ? `, ${monthDay(i.frame.closedAt)}` : ""}.`, rest: null };
  }
  const started = i.starts.get(i.here) ?? rfp.created_at;
  const dayN = Math.max(1, Math.floor((startOf(i.now.toISOString()) - startOf(started)) / DAY_MS) + 1);
  if (!i.frame.decision) return { lead: `Day ${dayN} in ${stageLabel(shownStageKey(i.here, teamFeaturesOn()))}.`, rest: "The plan is drawn once a pursue decision is recorded." };
  if (i.pace && i.today !== null && i.total > 0) {
    const share = Math.max(0, Math.min(1, (i.today - i.pace.from) / Math.max(1, i.pace.to - i.pace.from)));
    const expected = Math.round(share * i.total);
    const gap = expected - i.done;
    const left = rfp.submission_deadline ? daysLeft(rfp.submission_deadline, i.now, rfp.submission_timezone) : null;
    const where = `Day ${dayN} in ${stageLabel(shownStageKey(i.here, teamFeaturesOn()))}.`;
    const sent = DONE_STATES.has(rfp.lifecycle_state);
    const when = sent ? "submitted" : left === null ? "no due date yet" : left < 0 ? "due date passed" : left === 0 ? "due today" : `${count(left, "day")} to the due date`;
    const tally = `${i.done} of ${i.total} done, ${when}.`;
    if (i.today < i.pace.from) return { lead: where, rest: tally };
    const lead = gap > 0 ? `${count(gap, "question")} behind the plan’s pace.` : gap < 0 ? `${count(-gap, "question")} ahead of the plan’s pace.` : "On the plan’s pace.";
    return { lead, rest: `${where} ${tally}` };
  }
  return { lead: `Day ${dayN} in ${stageLabel(shownStageKey(i.here, teamFeaturesOn()))}.`, rest: null };
}

type Summary = Record<string, unknown> & { classification?: string; level?: string };

/** The past-bid and library shares: who this RFP's buyer and line of business have won and lost, and how much the library covers. */
export function fitShares(summary: Pick<GoNoGoSummary, "fit">, rfp: { issuer_name: string | null; line_of_business: string | null }): OverviewAnalysis["fit"] {
  const fit: OverviewAnalysis["fit"] = [];
  const past = summary.fit.past;
  const tally = (t: { won: number; lost: number }) => (t.won + t.lost ? { value: `${t.won} won of ${t.won + t.lost}`, share: t.won / (t.won + t.lost) } : { value: "None yet", share: null });
  if (past) {
    fit.push({ label: `Past bids with ${rfp.issuer_name}`, ...tally(past.issuer) });
    fit.push({ label: `${label(rfp.line_of_business)} bids`, ...tally(past.line) });
  }
  if (summary.fit.library) fit.push({ label: "Questions the library covers", value: `${summary.fit.library.approved} of ${summary.fit.library.total}`, share: summary.fit.library.approved / summary.fit.library.total });
  return fit;
}

function analysis(db: Db, frame: RfpFrame, pkg: ReturnType<typeof latestPackage>, summary: GoNoGoSummary, who: (id: string | null) => string): OverviewAnalysis | null {
  const { rfp } = frame;
  const tiers = tierHistory(db, rfp.rfp_id);
  const rec = latestTierRecommendation(db, rfp.rfp_id);
  const themes = latestWinThemes(db, rfp.rfp_id)?.themes.map((t) => t.theme) ?? [];
  if (!pkg && !tiers.length && !rec && !themes.length) return null;

  const s = (v: unknown) => (v ?? {}) as Summary;
  const first = (...lists: unknown[]) => lists.flatMap((l, i) => factorLines(String(i), l)).find((l) => l.text.trim())?.text ?? null;
  const scores = (pkg?.dimension_scores ?? {}) as Record<string, number | undefined>;
  const level = (v: unknown) => {
    const l = s(v).level;
    return typeof l === "string" && l !== "unknown" ? label(l) : null;
  };
  const gates = summary.risks.gates;
  const failed = db.select({ id: requirement_gates.gate_id }).from(requirement_gates).where(and(eq(requirement_gates.rfp_id, rfp.rfp_id), eq(requirement_gates.final_disposition, "fail"))).all().length;
  const passing = gates.total - gates.open - failed;
  const dimensions: Dimension[] = pkg
    ? [
        {
          key: "eligibility",
          name: "Eligibility",
          level: gates.total ? `${passing} of ${count(gates.total, "gate")} pass` : s(pkg.gate_summary).classification ? label(s(pkg.gate_summary).classification) : null,
          gate: !gates.total
            ? null
            : failed
              ? { family: "contradicts", text: `${failed} failed` }
              : gates.open
                ? { family: "unverified", text: `${gates.open} unresolved` }
                : { family: "supports", text: "All pass" },
          reason: first(s(pkg.gate_summary).blockers, s(pkg.gate_summary).conditions),
          score: scores.eligibility ?? null,
        },
        { key: "attractiveness", name: "Attractiveness", level: level(pkg.attractiveness_summary), gate: null, reason: first(s(pkg.attractiveness_summary).positive_factors, s(pkg.attractiveness_summary).concerns), score: scores.attractiveness ?? null },
        { key: "delivery", name: "Delivery", level: level(pkg.delivery_feasibility_summary), gate: null, reason: first(s(pkg.delivery_feasibility_summary).factors), score: scores.delivery_feasibility ?? null },
        { key: "risk", name: "Risk", level: level(pkg.risk_summary), gate: null, reason: first(s(pkg.risk_summary).risks), score: null },
      ]
    : [];

  const fit = fitShares(summary, rfp);

  const assigned = tiers[0] ?? null;
  const suggested = rec?.recommendation.recommended_tier ?? pkg?.recommended_support_tier ?? null;
  // A closed RFP reads as a record: a suggestion nobody took up then isn't drawn as waiting.
  const closed = CLOSED_STATES.has(rfp.lifecycle_state);
  const tier =
    assigned || (suggested && !closed)
      ? {
          assigned: assigned ? label(assigned.assigned_tier) : null,
          by: assigned ? `Assigned by ${who(assigned.assigned_by)}` : null,
          suggested: suggested ? label(suggested) : null,
          why: rec?.recommendation.rationale ? sentences(rec.recommendation.rationale, 1) : null,
        }
      : null;

  return { made_at: pkg?.generated_at ?? "", stale: !!summary.package?.stale, dimensions, fit, tier, themes };
}

/**
 * Findings earlier runs stored and nobody has handled yet, newest first, at most three. No new AI
 * task: final QA's read of the whole response, proposed changes to make answers agree still
 * waiting, the buyer's answers read from an addendum and not recorded, and suggested questions for
 * the buyer nobody kept or dropped.
 */
function noticed(db: Db, frame: RfpFrame, now: Date): Finding[] {
  const rfp_id = frame.rfp.rfp_id;
  const root = `/rfps/${rfp_id}`;
  const out: Finding[] = [];

  const read = responseRead(db, rfp_id);
  if (read.read && !read.read.stale)
    for (const [i, f] of read.findings
      .filter((x) => x.kind !== "repeat")
      .slice(0, 2)
      .entries())
      out.push({ key: `read:${i + 1}`, text: f.summary, sources: f.questions.map((q) => q.label).slice(0, 3), at: read.read.at, href: `${root}/review/final-qa`, where: "Review › Final QA" });

  const pending = db
    .select({ target: proposed_changes.target_id, at: proposed_changes.created_at })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.source, "consistency"), eq(proposed_changes.decision, "pending")))
    .all();
  if (pending.length) {
    const labels = pending.length
      ? db
          .select({ label: requirements.source_label })
          .from(requirements)
          .where(inArray(requirements.requirement_id, pending.map((p) => p.target)))
          .all()
          .map((r) => r.label)
          .filter((l): l is string => !!l)
      : [];
    out.push({
      key: "consistency",
      text: `${count(pending.length, "answer")} could disagree with another, and the proposed ${pending.length === 1 ? "change waits" : "changes wait"} for a decision.`,
      sources: [...labels.slice(0, 2), "Making answers agree"],
      at: pending.map((p) => p.at).sort().at(-1) ?? null,
      href: `${root}/drafting/changes`,
      where: "Draft › Changes",
    });
  }

  const answers = openAddendumAnswers(db, rfp_id);
  if (answers.length) {
    const files = [...new Set(answers.map((a) => a.file))];
    const ev = db
      .select({ at: workflow_events.event_at })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.addendum_answers_read")))
      .orderBy(desc(workflow_events.sequence))
      .get();
    out.push({
      key: "addendum",
      text: `The buyer answered ${count(answers.length, "question")} in ${files.length === 1 ? "an addendum" : "addenda"}, not recorded yet.`,
      sources: files.slice(0, 2),
      at: ev?.at ?? null,
      href: `${root}/qa`,
      where: "Plan & assign › Buyer Q&A",
    });
  }

  const suggested = openSuggestions(db, rfp_id);
  const qd = frame.rfp.questions_deadline;
  if (suggested.length && (!qd || Date.parse(qd) > now.getTime())) {
    out.push({
      key: "buyer_questions",
      text: `${count(suggested.length, "question")} for the buyer ${suggested.length === 1 ? "is" : "are"} suggested and not sent.${qd ? ` Questions close ${weekdayMonthDay(qd)}.` : ""}`,
      sources: ["Plan & assign › Buyer Q&A"],
      at: lastSuggested(db, rfp_id)?.event_at ?? null,
      href: `${root}/qa`,
      where: "Plan & assign › Buyer Q&A",
    });
  }

  return out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, FINDINGS_SHOWN);
}

/**
 * The RFP's open acts across its people, not only the viewer's. Today's acts are read once for
 * everyone on the RFP (owner, lead, writers, the questions' owners), so the person-only acts come in
 * too. "Assigned to you" is worded for a reader who isn't the assignee, with each person's count.
 */
function teamActs(db: Db, frame: RfpFrame, now: Date): Act[] {
  const { rfp } = frame;
  const owners = db
    .selectDistinct({ id: requirements.proposed_domain_owner_id })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp.rfp_id), eq(requirements.kind, "question")))
    .all()
    .map((r) => r.id)
    .filter((id): id is string => !!id);
  const ids = [...new Set([rfp.opportunity_owner_id, rfp.rfp_lead_id, ...rfp.proposal_writer_ids, ...owners].filter((id): id is string => !!id))];
  return rfpActs(db, peopleViewer(ids), rfp.rfp_id, now);
}

function nextUp(db: Db, frame: RfpFrame, yours: OverviewOptions["yours"] & object, now: Date, roster: Map<string, string>): RfpOverview["next"] {
  const rfp_id = frame.rfp.rfp_id;
  const mine = new Set(yours.filter((a) => a.rfpId === rfp_id && isMyMove(a)).map((a) => a.id));
  const acts = teamActs(db, frame, now).sort(compareActs);
  const open = acts.filter((a) => a.group !== "waiting");
  const waiting = acts.filter((a) => a.group === "waiting");

  const items = open.map((a): NextItem => {
    const tail = a.objectLabel.split(" · ").slice(1).join(" · ") || null;
    let title = a.title;
    let detail = tail;
    if (a.kind === "draft_assigned") {
      const split = draftSplit(db, rfp_id, roster);
      title = title.replace(/ assigned to you$/, "");
      detail = split || null;
    }
    return { id: a.id, group: a.group, when: a.dueText, now: a.dueNow, title, detail, where: a.stage, href: a.href, yours: mine.has(a.id) };
  });

  let line: string | null = null;
  if (waiting.length) {
    const names = [...new Set(waiting.map((w) => w.waitingOn?.name).filter((n): n is string => !!n))];
    const sme = waiting.filter((w) => w.kind === "waiting_sme").length;
    const what = sme === waiting.length ? count(sme, "expert question") : count(waiting.length, "item");
    line = `${what}${names.length ? ` with ${names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ")}` : ""}`;
  }
  return { items: items.slice(0, NEXT_SHOWN), more: Math.max(0, items.length - NEXT_SHOWN), waiting: line };
}

/** "Neil Perez 12 · Joana Neal 9": the questions each person owns with no draft yet, most first. */
function draftSplit(db: Db, rfp_id: string, roster: Map<string, string>): string {
  const rows = db.all<{ owner: string; n: number }>(sql`
    select r.proposed_domain_owner_id as owner, count(*) as n from requirements r
    where r.rfp_id = ${rfp_id} and r.kind = 'question' and r.proposed_domain_owner_id is not null
      and coalesce((select status from response_items x where x.requirement_id = r.requirement_id order by version desc limit 1), 'not_started') = 'not_started'
    group by r.proposed_domain_owner_id order by n desc`);
  return rows.map((r) => `${actorName(r.owner, roster)} ${r.n}`).join(" · ");
}

/**
 * Done: the milestones on the record, newest first, each with who and when. A first draft counts
 * once, and the same milestone by the same hand twice running (each files added re-reads the
 * package) reads once, at its latest.
 */
function done(db: Db, events: Event[], root: string, roster: Map<string, string>): DoneItem[] {
  const keep = new Set<string>(MILESTONE_EVENTS);
  const milestones = events.filter((e) => keep.has(e.event_type));
  // The same names Activity gives, so one event has one actor on every page.
  const actedBy = whoActedOn(db, milestones, roster);
  const out: DoneItem[] = [];
  let drafted = false;
  for (const e of milestones) {
    if (e.event_type === "response_item.drafted") {
      if (drafted) continue;
      drafted = true;
    }
    const what = e.event_type === "response_item.drafted" ? "Drafting started" : eventLabel(e.event_type);
    const by = actedBy(e);
    const item = { sequence: e.sequence, what, who: actorLabel(by), actorId: by.person ? e.actor_id : null, at: e.event_at, href: `${root}/timeline` };
    const last = out.at(-1);
    if (last && last.what === item.what && last.who === item.who) out[out.length - 1] = item;
    else out.push(item);
  }
  return out.reverse().slice(0, DONE_SHOWN);
}

/**
 * D-193 section 4: what Ask's empty state suggests on the Overview, for where the RFP stands. The
 * second asks after the decision a person recorded, or what would move the system's suggestion
 * before one, or the outcome once closed; a closed RFP has no deadline left to worry about.
 */
export function overviewMoves(db: Db, rfp_id: string): string[] | null {
  const frame = rfpFrame(db, rfp_id);
  if (!frame) return null;
  const { rfp, decision } = frame;
  const state = rfp.lifecycle_state;
  const why =
    state === "won_closed"
      ? "What won it for us?"
      : state === "lost_closed"
        ? "What cost us the award?"
        : decision
          ? `Why did we decide ${lower(decision.decision)}?`
          : "What would change the recommendation?";
  return ["Brief me in three sentences", why, CLOSED_STATES.has(state) ? "What should we reuse next time?" : "What could stop us submitting on time?"];
}
