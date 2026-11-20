import { and, count, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { PURSUIT_DECISION } from "@/lib/domain/enums";
import { ai_runs, people, requirement_gates, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { latestPackage, packageJudgeAdapter, type DecisionPackageRow } from "./context";
import { decisionHistory, NEXT_ACTION, type PursuitDecision } from "./decision";
import { latestAuthorization } from "./predecision";
import { latestTierRecommendation, tierHistory } from "./tier";
import { isPast } from "@/lib/rfp/dates";
import { daysLeft } from "@/lib/time/zone";
import { DAY_MS } from "@/lib/time/day";

/**
 * decide.md Decision (WO-UI-24). One read for the numbered column: the package, the
 * records on file, the gate count, the runs and the decide events behind it.
 */


const DECIDE_EVENTS = [
  "decision_package.generated",
  "predecision_work.authorized",
  "bid_decision.recorded",
  "support_tier.assigned",
  "support_tier.overridden",
] as const;

export interface FactorLine {
  /** "Factor", "Concern", "Risk", "Possible blocker", "Condition": the word leads the line. */
  kind: string;
  text: string;
  /** `chunk:<package_item_id>:<locator>` for each package citation, with its locator as the label. */
  cites: Array<{ ev: string; label: string }>;
}

interface RawFactor {
  text?: string;
  citations?: Array<{ source_object_type?: string; source_object_id?: string; locator_value?: string }>;
}

/**
 * A locator as a person reads it: "Questions!B2" is "Questions, row 2". Page and
 * paragraph locators already read, so they pass through.
 */
export function readableLocator(locator: string): string {
  const cell = /^'?(.+?)'?!\$?[A-Z]{1,3}\$?(\d+)$/.exec(locator.trim());
  return cell ? `${cell[1]}, row ${cell[2]}` : locator;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function factorLines(kind: string, list: unknown): FactorLine[] {
  if (!Array.isArray(list)) return [];
  return (list as RawFactor[])
    .filter((f) => typeof f?.text === "string" && f.text.trim())
    .map((f) => ({
      kind,
      text: f.text!.trim(),
      cites: (f.citations ?? [])
        // A model sometimes names a section ("gates") where the file id goes: no link to nothing (end-to-end run).
        .filter((c) => c.source_object_type === "package_item" && c.source_object_id && UUID.test(c.source_object_id) && c.locator_value)
        .map((c) => ({ ev: `chunk:${c.source_object_id}:${c.locator_value}`, label: readableLocator(c.locator_value!) })),
    }));
}

/**
 * Section 2's consequence line: what waiting costs the plan, or how the decision landed against its due time.
 * The plan's days are calendar days on the deadline's clock (`zone`), as the header counts them (D-053, D-288).
 * A decision due later today is not yet due; it was due once its moment has passed.
 */
export function slaConsequence(input: { due: string | null; deadline: string | null; decidedAt: string | null; now: Date; fmt: (iso: string) => string; zone?: string | null; slaPending?: boolean }): string {
  const { due, deadline, decidedAt, now, fmt, zone, slaPending = false } = input;
  if (decidedAt) {
    if (!due) return `Decided ${fmt(decidedAt)}.`;
    // Elapsed whole days after the due moment, rounded up: a decision an hour late is a day late. Not a "days left" count.
    const late = Math.ceil((Date.parse(decidedAt) - Date.parse(due)) / DAY_MS);
    return late > 0 ? `Decided ${fmt(decidedAt)}, ${late} day${late === 1 ? "" : "s"} after it was due.` : `Decided ${fmt(decidedAt)}, inside the ${slaPending ? "proposed " : ""}SLA.`;
  }
  if (!due) return "The package set no decision date.";
  const planDays = deadline ? daysLeft(deadline, now, zone) : null;
  const toDue = daysLeft(due, now, zone) ?? 0;
  if (isPast(due, now, zone)) {
    return planDays !== null && planDays > 0
      ? `The decision was due ${fmt(due)}. Each day it waits comes off the plan's ${planDays} days.`
      : `The decision was due ${fmt(due)}.`;
  }
  if (planDays === null) return `Due ${fmt(due)}. The submission deadline is not extracted, so the plan's length is not known.`;
  return `Deciding on ${fmt(due)} leaves the plan ${Math.max(0, planDays - toDue)} of its ${planDays} days.`;
}

export function decisionView(db: Db, rfp_id: string) {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const pkg = latestPackage(db, rfp_id);
  const tierRec = latestTierRecommendation(db, rfp_id);
  const runIds = [pkg?.ai_run_id, tierRec?.ai_run_id].filter((x): x is string => !!x);
  const runs = runIds.length
    ? db
        .select({ id: ai_runs.ai_run_id, task_id: ai_runs.task_id, tier: ai_runs.tier, cost_usd: ai_runs.cost_usd, generated_at: ai_runs.generated_at, status: ai_runs.status })
        .from(ai_runs)
        .where(inArray(ai_runs.ai_run_id, runIds))
        .all()
    : [];
  const events = db
    .select({ sequence: workflow_events.sequence, event_type: workflow_events.event_type, actor_id: workflow_events.actor_id, actor_type: workflow_events.actor_type, event_at: workflow_events.event_at, correlation_id: workflow_events.correlation_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, [...DECIDE_EVENTS])))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const gateCount = db.select({ n: count() }).from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).get()?.n ?? 0;
  const roster = decisionRoster(db);

  return {
    rfp,
    pkg,
    judgeAdapter: pkg ? packageJudgeAdapter(db, pkg.decision_package_id) : null,
    decisions: decisionHistory(db, rfp_id),
    auth: latestAuthorization(db, rfp_id),
    tiers: tierHistory(db, rfp_id),
    tierRec,
    runs,
    events,
    gateCount,
    roster,
  };
}

export type DecisionView = NonNullable<ReturnType<typeof decisionView>>;

/** Everyone on People, as the Decision page names them: its names, and who can make an executive override. */
export function decisionRoster(db: Db): Array<{ id: string; name: string; title: string | null }> {
  return db.select({ id: people.person_id, name: people.name, title: people.title }).from(people).all();
}

/** The props the Decision page gives its pursue form (`DecisionForm`), all but the person and the submit. */
export interface PursueForm {
  /** The package's suggestion, the form's dashed mark; null with no package. */
  systemRecommendation: PursuitDecision | null;
  decisionPackageId: string | null;
  executives: Array<{ id: string; name: string; title: string | null }>;
  /** The package's sections, offered as "Evidence considered"; none with no package. */
  evidence: Array<{ value: string; label: string }>;
  nextActions: Record<PursuitDecision, string>;
  /** The decisions offered: only no-pursue before a package exists. */
  decisions: readonly PursuitDecision[];
}

/**
 * What the Decision page's pursue form is drawn from: the latest package's suggestion and id, who can make an executive
 * override, the package's sections as evidence, the next step each decision leads to, and the decisions offered. The page and
 * the always-human card on Ask both draw the form from this, so the card asks what the page asks.
 */
export function pursueForm(v: { pkg: DecisionPackageRow | null; roster: ReturnType<typeof decisionRoster> }): PursueForm {
  const { pkg } = v;
  const executives = v.roster.map((p) => ({ id: p.id, name: p.name, title: p.title }));
  // D-545: with no package every decision is offered, with nothing to override.
  if (!pkg) return { systemRecommendation: null, decisionPackageId: null, executives, evidence: [], nextActions: NEXT_ACTION, decisions: PURSUIT_DECISION };
  const id = pkg.decision_package_id;
  return {
    systemRecommendation: pkg.recommended_decision,
    decisionPackageId: id,
    executives,
    evidence: [
      { value: `package:${id}:gates`, label: "Blockers and conditions" },
      { value: `package:${id}:attractiveness`, label: "Attractiveness" },
      { value: `package:${id}:feasibility`, label: "Feasibility" },
      { value: `package:${id}:risk`, label: "Risk" },
      { value: `package:${id}:tier`, label: "Support tier" },
      { value: `package:${id}:missing`, label: "Missing information" },
    ],
    nextActions: NEXT_ACTION,
    decisions: PURSUIT_DECISION,
  };
}
