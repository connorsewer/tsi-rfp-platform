/**
 * `npx tsx src/lib/decide/selfcheck.ts`
 *
 * Walks the Saskatchewan RFP in `data/rfp.sqlite` through the whole decision
 * path: package, re-rank, pursue decision with an override, pre-decision
 * authorization, a White Glove override of a Standard recommendation, plan,
 * approval.
 *
 * Providers (AGENTS.md §"Provider usage"):
 *   - `generate` goes to the real gateway first. The Anthropic key has no credit
 *     today, so it fails; the failure is printed as `blocked: <error>` and the
 *     deterministic stub takes over. The path still runs end to end.
 *   - `judge` always goes to the real gateway. TypeSafe works and the dimension
 *     scoring is the point of item 1, so it is never stubbed here.
 *   - `DECIDE_SELFCHECK_PROVIDER=openai|anthropic` forces one provider for `generate`.
 */
process.loadEnvFile?.(".env"); // AGENTS.md: keys live only in .env; standalone tsx scripts load it themselves.
import { eq, like } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { extracted_fields, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import type { AiProvider } from "@/lib/domain/enums";
import { policy } from "@/config/policy";
import { confirmField } from "@/lib/extract/confirm";
import { generateDecisionPackage } from "./package";
import { weightedRecommendation } from "./rank";
import { recordBidDecision } from "./decision";
import { authorizePreDecisionWork } from "./predecision";
import { assignTier, recommendTier } from "./tier";
import { approvePlan, generatePlan, planFor } from "./plan";
import { createDecideStubGateway } from "./stub-gateway";
import { DAY_MS } from "@/lib/time/day";
import { instantMs } from "@/lib/time/zone";

const ACTOR = "nikki.parker";
const blocked: string[] = [];

/**
 * Real `generate` with the stub behind it, and the real `judge` in front always.
 * One wrapper so every call site in the module stays unaware of it.
 */
function resilientGateway(real: AiGateway | null, provider: AiProvider | undefined): AiGateway {
  const stub = createDecideStubGateway();
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (real) {
        try {
          const run = await real.generate(task, input, provider ? { ...opts, provider } : opts);
          // A structured refusal is as blocking as a thrown error: the task
          // returned no result, so the stub carries the path from here.
          const out = run.output as { status?: string; failure?: { reason_code?: string; summary?: string } | null };
          if (out?.status === "ok") return run;
          const why = out?.failure ? `${out.failure.reason_code}: ${out.failure.summary}` : `returned ${out?.status ?? "no status"}`;
          console.log(`  blocked: ${task.id} ${why}`);
          blocked.push(`${task.id} refused — ${why}`);
        } catch (err) {
          const message = (err as Error).message;
          console.log(`  blocked: ${task.id} ${message}`);
          blocked.push(`${task.id}: ${message}`);
        }
      }
      console.log(`  ${task.id}: running the deterministic stub instead.`);
      return stub.generate(task, input, opts);
    },
    async judge(state, questions, opts): Promise<JudgeResult> {
      if (!real) return stub.judge(state, questions, opts);
      return real.judge(state, questions, opts);
    },
  };
}

async function realGateway(): Promise<AiGateway | null> {
  try {
    const mod: unknown = await import("@/lib/ai-gateway/index");
    return (mod as { gateway?: AiGateway }).gateway ?? null;
  } catch (err) {
    console.log(`  blocked: gateway import ${(err as Error).message}`);
    return null;
  }
}

function eventsSince(db: Db, rfp_id: string, sequence: number) {
  return db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).orderBy(workflow_events.sequence).all().filter((e) => e.sequence > sequence);
}

function printEvents(db: Db, rfp_id: string, since: number, headline: string): number {
  const rows = eventsSince(db, rfp_id, since);
  console.log(`  ${headline}`);
  for (const e of rows) {
    const move = e.previous_state || e.new_state ? ` [${e.previous_state ?? "—"} -> ${e.new_state ?? "—"}]` : "";
    console.log(`    #${e.sequence} ${e.event_type}${move} by ${e.actor_id} (${e.actor_type})${e.reason ? ` — ${e.reason.slice(0, 90)}` : ""}`);
  }
  return rows.length ? rows[rows.length - 1].sequence : since;
}

function lastSequence(db: Db, rfp_id: string): number {
  const rows = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).orderBy(workflow_events.sequence).all();
  return rows.length ? rows[rows.length - 1].sequence : 0;
}

/**
 * The plan back-plans from the submission deadline, and the extraction stub does
 * not parse dates, so the demo row has none. Confirm one the way the extraction
 * page does — extract's own `confirmField`, which writes the RFP column and its
 * event. The date is a self-check stand-in and is printed as one: it was not
 * read from the solicitation and nobody should quote it.
 */
function ensureDeadline(db: Db, rfp_id: string): void {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
  if (rfp.submission_deadline) return;
  const field = db
    .select()
    .from(extracted_fields)
    .where(eq(extracted_fields.rfp_id, rfp_id))
    .all()
    .find((f) => f.field_name === "submission_deadline");
  if (!field) {
    console.log("  [selfcheck] no submission_deadline field to confirm; the plan step will be skipped.");
    return;
  }
  const standIn = new Date(Date.now() + 30 * DAY_MS).toISOString();
  const result = confirmField(db, { extracted_field_id: field.extracted_field_id, human_value: standIn, confirmed_by: "decide.selfcheck" });
  console.log(`  [selfcheck] no deadline was extracted (the extraction stub does not parse dates). Confirmed a STAND-IN deadline of ${standIn} through extract's confirmField so the plan has something to back-plan from. Not a fact about this solicitation.`);
  if (!result.ok) console.log(`  [selfcheck] confirmField refused: ${result.error}`);
}

async function main() {
  const db = openDb("./data/rfp.sqlite");
  const rfp = db.select().from(rfp_opportunities).where(like(rfp_opportunities.rfp_name, "%Saskatchewan%")).get();
  if (!rfp) {
    console.error("[selfcheck] No Saskatchewan RFP in data/rfp.sqlite. Run `npx tsx src/lib/extract/selfcheck.ts` first.");
    process.exit(1);
  }
  const rfp_id = rfp.rfp_id;
  const correlation_id = `decide-selfcheck-${Date.now()}`;
  console.log(`RFP: ${rfp.rfp_name}\n  state: ${rfp.lifecycle_state} | tier: ${rfp.support_tier ?? "none"} | deadline: ${rfp.submission_deadline ?? "not extracted"}`);

  // Nobody writes package_acquisition -> package_ready yet (the coordinator is
  // adding it to ingest's attestPackage), and the decide module's transitions
  // start at analysis_in_progress. Set it directly and say so.
  if (rfp.lifecycle_state !== "analysis_in_progress") {
    console.log(`  [selfcheck] lifecycle_state ${rfp.lifecycle_state} -> analysis_in_progress, set directly. The decide module's own transitions start there; this one belongs to ingest and extract.`);
    db.update(rfp_opportunities).set({ lifecycle_state: "analysis_in_progress" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
  }

  ensureDeadline(db, rfp_id);

  const provider = process.env.DECIDE_SELFCHECK_PROVIDER as AiProvider | undefined;
  const gateway = resilientGateway(await realGateway(), provider);
  let seq = lastSequence(db, rfp_id);
  let cost = 0;

  // The decision package, with the judge's dimension scores.
  console.log("\n1. Decision package (AI-TASK-006 + judge score questions)");
  const pkg = await generateDecisionPackage(db, gateway, rfp_id, correlation_id);
  cost += pkg.cost_usd;
  if (pkg.status !== "ok" || !pkg.decision_package) {
    console.error(`  [selfcheck] no package: ${pkg.reason}`);
    process.exit(1);
  }
  const p = pkg.decision_package;
  console.log(`  version ${p.version} | recommends ${p.recommended_decision} (${p.recommendation_confidence.toFixed(2)}) | tier ${p.recommended_support_tier}`);
  console.log(`  gates ${JSON.stringify(p.gate_summary).slice(0, 80)}… | attractiveness ${(p.attractiveness_summary as { level?: string }).level} | feasibility ${(p.delivery_feasibility_summary as { level?: string }).level} | risk ${(p.risk_summary as { level?: string }).level}`);
  console.log(`  decision due ${p.decision_due_at} | owner ${p.required_decision_owner_id}`);
  console.log(`  judge: ${pkg.judge_adapter ?? "unavailable"}${pkg.judge_blocked_reason ? ` (${pkg.judge_blocked_reason})` : ""} | scores ${JSON.stringify(pkg.dimension_scores)}`);
  console.log(`  missing information: ${p.missing_information.length} item(s) | assumptions: ${p.material_assumptions.length}`);
  seq = printEvents(db, rfp_id, seq, "events:");

  // Re-rank under two weight sets. No model call.
  console.log("\n2. Re-rank (pure, no model call)");
  const equal = policy.decision.dimension_weights.value;
  const eligibilityLed = { eligibility: 3, attractiveness: 1, delivery_feasibility: 1 };
  for (const [name, weights] of [["policy weights (all 1.0)", equal], ["eligibility-led (3/1/1)", eligibilityLed]] as const) {
    const ranked = weightedRecommendation(p.dimension_scores, weights);
    console.log(`  ${name}: ${ranked.recommendation}${ranked.weighted_score === null ? "" : ` at ${ranked.weighted_score.toFixed(2)} of 5`} — ${ranked.explanation}`);
  }

  // Pre-decision work: 8 hours, authorized by a person.
  console.log("\n3. Pre-decision work authorization");
  const auth = authorizePreDecisionWork(db, { rfp_id, authorized_by: ACTOR, effort_cap_hours: 8, correlation_id });
  console.log(`  ${auth.authorization.effort_cap_hours} hours to ${auth.authorization.decision_due_at}, escalates to ${auth.authorization.escalation_owner_id} | cap is ${policy.decision.pre_decision_effort_cap_hours.status}`);
  console.log(`  permitted: ${auth.authorization.permitted_task_types.join(", ")}`);
  console.log(`  prohibited: ${auth.authorization.prohibited_task_types.join(", ")}`);
  seq = printEvents(db, rfp_id, seq, "events:");

  // The pursue decision, overriding the package.
  console.log("\n4. Bid decision (a person, a rationale, the recommendation kept)");
  const decision = recordBidDecision(db, {
    rfp_id,
    decision: "pursue",
    decision_source: "standard_owner_decision",
    decision_owner_id: ACTOR,
    rationale: "Incumbent-adjacent work, the deadline is workable, and the insurance gate is a known quantity.",
    conditions: ["Confirm the $5M liability cover before the forms go out."],
    decision_package_id: p.decision_package_id,
    override_reason: `Recorded as pursue against a ${p.recommended_decision.replace(/_/g, " ")} recommendation: the gate is administrative, not disqualifying.`,
    correlation_id,
  });
  console.log(`  ${decision.bid_decision.decision} by ${decision.bid_decision.decision_owner_id} | system recommended ${decision.bid_decision.system_recommendation} | override ${decision.override_flag ? `yes — ${decision.bid_decision.override_reason?.slice(0, 70)}` : "no"}`);
  console.log(`  ${decision.previous_state} -> ${decision.new_state}`);
  seq = printEvents(db, rfp_id, seq, "events:");

  // Tier: White Glove over a Standard recommendation.
  console.log("\n5. Support tier (AI-TASK-007 recommends, a person assigns)");
  const rec = await recommendTier(db, gateway, rfp_id, correlation_id);
  cost += rec.cost_usd;
  console.log(`  recommendation: ${rec.recommendation?.recommended_tier ?? `none (${rec.reason})`} — ${rec.recommendation?.rationale.slice(0, 90) ?? ""}`);
  const tier = assignTier(db, {
    rfp_id,
    assigned_tier: "white_glove",
    assigned_by: ACTOR,
    override_reason: "Strategic provincial account with executive visibility; the standard package does not cover the review load.",
    correlation_id,
  });
  console.log(`  assigned ${tier.assignment.assigned_tier} over ${tier.assignment.recommended_tier} | override ${tier.override_flag} | ${tier.assignment.deliverables.length} deliverables at ${tier.assignment.service_package_version}`);
  console.log(`  ${tier.previous_state} -> ${tier.new_state}`);
  seq = printEvents(db, rfp_id, seq, "events:");

  // Plan, back-planned from the deadline, then approved.
  console.log("\n6. Project plan (AI-TASK-008, back-planned) and approval");
  const plan = await generatePlan(db, gateway, rfp_id, correlation_id);
  cost += plan.cost_usd;
  if (plan.status !== "ok") {
    console.error(`  [selfcheck] no plan: ${plan.reason}`);
    process.exit(1);
  }
  console.log(`  ${plan.milestones.length} milestones, ${plan.tasks.length} tasks | ${plan.clamped} date(s) pulled back to the deadline | submission milestone added: ${plan.submission_milestone_added}`);
  const { milestones, tasks: taskRows } = planFor(db, rfp_id);
  const rfpRow = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
  const deadlineMs = instantMs(rfpRow.submission_deadline, rfpRow.submission_timezone);
  for (const m of milestones) {
    console.log(`    ${m.planned_at.slice(0, 10)} ${m.source_deadline ? "*" : " "} ${m.title} (${m.owner_role})`);
  }
  const late = [...milestones.map((m) => m.planned_at), ...taskRows.map((t) => t.due_at)].filter((d) => instantMs(d) > deadlineMs);
  console.log(`  back-planning invariant: ${late.length === 0 ? "holds — nothing is scheduled past the deadline" : `BROKEN — ${late.length} date(s) past it`}`);
  for (const t of taskRows) {
    const effort = t.effort_hours_low === null || t.effort_hours_high === null ? "effort not estimated" : `${t.effort_hours_low}–${t.effort_hours_high}h`;
    console.log(`    due ${t.due_at.slice(0, 10)} ${t.title} (${t.owner_role}, ${effort})`);
  }
  seq = printEvents(db, rfp_id, seq, "events:");

  const approval = approvePlan(db, { rfp_id, approved_by: ACTOR, kickoff_waiver_reason: "Kickoff waived for the demo; the call is held offline.", correlation_id });
  console.log(`  approved by ${ACTOR}: ${["tier_assigned", ...approval.states].join(" -> ")} | kickoff waived: ${approval.kickoff_waived}`);
  console.log("  note: WORKFLOW_EVENT_TYPES has no `kickoff.waived`; the waiver rides on the kickoff_pending -> planning state change. Reported, not added.");
  printEvents(db, rfp_id, seq, "events:");

  const final = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
  console.log(`\nFinal: ${final.lifecycle_state} | decision ${final.decision_state} | tier ${final.support_tier} | next action: ${final.next_action}`);
  console.log(`Cost for this run: $${cost.toFixed(4)}`);
  console.log(blocked.length === 0 ? "Nothing was blocked." : `Blocked, stubbed through:\n  ${blocked.join("\n  ")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
