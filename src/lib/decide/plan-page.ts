import { and, asc, eq, sql } from "drizzle-orm";
import { span } from "@/lib/rfp/lifecycle";
import type { Me } from "@/lib/auth/accounts";
import { latestStepJob } from "@/lib/chain/steps";
import { latestPackage } from "@/lib/decide/context";
import { foundField, kickoffAnswers, kickoffWaiver } from "@/lib/decide/kickoff";
import { kickoffQuestions } from "@/lib/decide/kickoff-questions";
import { planFor, planTier, TIER_CHANGE_STATES } from "@/lib/decide/plan";
import { latestTierRecommendation, tierHistory } from "@/lib/decide/tier";
import type { Db } from "@/lib/domain/db";
import { people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { isJobLive } from "@/lib/extract/jobs";
import { isoOrNull } from "@/lib/extract/metadata";
import { requiredFormsView } from "@/lib/extract/required-forms-view";
import { rfpAssignments } from "@/lib/rfp/assignments";
import { rfpFrame } from "@/lib/rfp/frame";
import { keyDates } from "@/lib/rfp/key-dates";
import { dayInZone, readInstant, zoneOr } from "@/lib/time/zone";
import { outlineFor } from "@/lib/write/answers";

const APPROVED_STATES = span("planning", "awaiting_outcome");

/**
 * What Plan & assign shows one person: the page renders it, and Ask reads
 * it through the plan's view. Null when the RFP doesn't exist. `frame` is the RFP header's
 * reading, passed by the page so it shares the layout's (`rfpFrameForPage`).
 */
export function planPage(db: Db, rfp_id: string, viewer: Pick<Me, "actorId" | "name" | "role">, frame: typeof rfpFrame = rfpFrame) {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const { milestones, tasks, history, tier, tierRec, suggested, planned, pursued, approved, planRunning, canConfirm, canSetTier, questions, kickoff } = tierAndPlan(db, rfp);
  const tasksDone = tasks.filter((t) => t.status === "complete").length;
  const forms = requiredFormsView(db, rfp_id);
  const shownTier = tier ?? planned ?? suggested;
  // The header's reading of the deadline, offset included, so the two never disagree.
  const deadlineSource = frame(db, rfp_id)?.deadlineSource ?? null;
  const deadlineMs = rfp.submission_deadline ? Date.parse(rfp.submission_deadline) : null;
  // The deadline day on the RFP's clock is the latest day a plan date picker offers.
  const deadlineAt = readInstant(rfp.submission_deadline, rfp.submission_timezone);
  const lastDay = deadlineAt ? dayInZone(deadlineAt, zoneOr(rfp.submission_timezone)) : null;
  // A viewer sees the plan without the row menus; the acts refuse them anyway.
  const canEdit = viewer.role !== "viewer";
  // A waived kick-off folds to one line; the questions stay one click away.
  const waived = kickoff ? null : kickoffWaiver(db, rfp_id);
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const rosterNames = new Map(roster.map((p) => [p.id, p.name] as const));
  const owners = [{ id: viewer.actorId, name: `${viewer.name} (you)` }, ...roster];
  // Found in the package but not yet on the RFP: read as a suggestion, not as fact.
  const methodFound = rfp.submission_method.length ? null : foundField(db, rfp_id, "submission_method");
  const questionsFound = rfp.questions_deadline ? null : foundField(db, rfp_id, "questions_deadline");
  const questionsFoundAt = questionsFound ? isoOrNull(questionsFound, rfp.submission_timezone) : null;

  const load = rfpAssignments(db, rfp_id);
  // The bulk owner sheet groups questions by section, as the Answers list does.
  // D-174: by the RFP's own headings once it has them.
  const outline = outlineFor(db, rfp_id);
  const sections = [
    ...db
      .select({ requirement_id: requirements.requirement_id, source_label: requirements.source_label })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
      .orderBy(asc(requirements.ordinal), sql`rowid`)
      .all()
      .reduce((m, q) => m.set(outline.section(q), (m.get(outline.section(q)) ?? 0) + 1), new Map<string, number>()),
  ].map(([section, count]) => ({ section, count }));
  const names = new Map([[viewer.actorId, viewer.name], ...rosterNames]);

  return {
    rfp,
    milestones,
    tasks,
    tasksDone,
    forms,
    history,
    tier,
    tierRec,
    suggested,
    planned,
    shownTier,
    deadlineSource,
    deadlineMs,
    lastDay,
    canEdit,
    pursued,
    approved,
    planRunning,
    canConfirm,
    canSetTier,
    questions,
    kickoff,
    waived,
    roster,
    rosterNames,
    owners,
    methodFound,
    questionsFound,
    questionsFoundAt,
    dates: keyDates(db, rfp),
    load,
    sections,
    names,
  };
}

export type PlanPage = NonNullable<ReturnType<typeof planPage>>;

/**
 * What "Confirm tier and plan" stands on: the plan, the tier on record and the one suggested, the tier the plan
 * was drafted for, whether it can be confirmed now, and the kick-off answers. Plan & assign and the act's always-human card on
 * Ask both read it here, so the card offers what the page offers.
 */
export function tierAndPlan(db: Db, rfp: typeof rfp_opportunities.$inferSelect) {
  const { milestones, tasks } = planFor(db, rfp.rfp_id);
  const history = tierHistory(db, rfp.rfp_id);
  const tier = rfp.support_tier ?? history[0]?.assigned_tier ?? null;
  const tierRec = latestTierRecommendation(db, rfp.rfp_id);
  const suggested = tierRec?.recommendation.recommended_tier ?? latestPackage(db, rfp.rfp_id)?.recommended_support_tier ?? null;
  const planned = planTier(db, rfp.rfp_id) ?? tier;
  const pursued = rfp.lifecycle_state === "pursue_approved" || rfp.lifecycle_state === "tier_assigned";
  const approved = APPROVED_STATES.includes(rfp.lifecycle_state);
  const planRunning = isJobLive(latestStepJob(db, rfp.rfp_id, "plan"));
  // D-545: no plan drafted yet and no tier suggestion yet stop nothing; the person confirms what is there.
  const canConfirm = pursued;
  // D-220. Past confirming, the tier stays the person's to set until the package goes out.
  const canSetTier = (TIER_CHANGE_STATES as readonly string[]).includes(rfp.lifecycle_state);
  // D-113: the questions every plan asks; a super admin changes them on the page.
  const questions = kickoffQuestions(db);
  const kickoff = kickoffAnswers(db, rfp.rfp_id, questions);
  return { milestones, tasks, history, tier, tierRec, suggested, planned, pursued, approved, planRunning, canConfirm, canSetTier, questions, kickoff };
}
