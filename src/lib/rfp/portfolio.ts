import { asksLive } from "./deadline-state";
import { and, inArray, notInArray, sql } from "drizzle-orm";
import { LAST_ROW_WINS_SQL, VALUE_SQL } from "@/lib/extract/field-value";
import { rfpShortName } from "@/lib/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { jobs, rfp_opportunities } from "@/lib/domain/schema";
import { rfpSignalCounts } from "@/lib/intake/intake";
import { compareActs, isMyMove, type Act } from "@/lib/today/acts";
import { isPersonsOwn } from "./mine";
import { handoffCard, prioritize, priorityLevel, riskLevel } from "@/lib/shell/prioritize";
import type { PortfolioRow } from "./portfolio-views";
import { trackedOnlyRfpIds } from "./crm-tracked";
import { isDone } from "./lifecycle";
import { QUIET_KINDS } from "@/lib/chain/queue";
import { hiddenPractice } from "@/lib/tour/practice-scope";
import { peopleNames } from "@/lib/people/roster";
import { personNextStep } from "./next-step";
import { actorName } from "@/lib/shell/people";

const NO_SIGNALS = { open_gate_count: 0, at_risk_milestone_count: 0, awaiting_sme_count: 0 };

/**
 * rfps-portfolio.md. Every RFP in priority order with what the row needs, in a handful of reads.
 * The next action is the RFP's top open act on Today when `acts` are passed, linked to
 * where it's done. The stored `next_action` is a note from the last stage step and can go stale, so
 * it only shows when Today has nothing open for the RFP; a next step a person set shows over both.
 */
export function portfolioRows(db: Db, now = new Date(), acts: readonly Act[] = [], viewer: string[] | null = null): PortfolioRow[] {
  // D-132: a practice RFP shows only to the person working it; with no viewer, to nobody.
  const hidden = hiddenPractice(db, viewer);
  const all = db.select().from(rfp_opportunities).all().filter((r) => !hidden.has(r.rfp_id));
  const names = peopleNames(db);
  const signals = rfpSignalCounts(db);
  const spend = new Map(
    db.all<{ rfp_id: string; usd: number }>(sql`select rfp_id, coalesce(sum(cost_usd), 0) as usd from ai_runs where rfp_id is not null group by rfp_id`).map((r) => [r.rfp_id, Number(r.usd)] as const),
  );
  const running = new Map<string, string>();
  for (const j of db.select().from(jobs).where(and(inArray(jobs.status, ["queued", "running"]), notInArray(jobs.kind, [...QUIET_KINDS]))).all()) {
    if (j.rfp_id && !running.has(j.rfp_id)) running.set(j.rfp_id, j.progress_message ?? `${j.kind} running`);
  }

  // The deadline as the package wrote it, so the list reads the same clock as the RFP header.
  const deadlineSource = new Map(
    db
      .all<{ rfp_id: string; v: string | null }>(sql.raw(`select rfp_id, ${VALUE_SQL} as v from extracted_fields where field_name = 'submission_deadline' order by ${LAST_ROW_WINS_SQL}`))
      .map((r) => [r.rfp_id, r.v] as const),
  );
  const tracked = trackedOnlyRfpIds(db);
  const topAct = new Map<string, Act>();
  for (const a of [...acts].sort(compareActs)) if (a.rfpId && !topAct.has(a.rfpId)) topAct.set(a.rfpId, a);
  const waitsOnViewer = new Set(acts.filter((a) => a.rfpId && isMyMove(a)).map((a) => a.rfpId!));

  const rows = all.map((r) => {
    // D-213: a person's next step holds over Today's act until they take it off or a stage step writes its own.
    const mine = isDone(r.lifecycle_state) ? null : personNextStep(r);
    const act = mine ? undefined : topAct.get(r.rfp_id);
    const base = {
      rfp_id: r.rfp_id,
      rfp_name: r.rfp_name,
      short_name: rfpShortName(r),
      issuer_name: r.issuer_name,
      solicitation_number: r.solicitation_number,
      owner_id: r.opportunity_owner_id,
      lead_id: r.rfp_lead_id,
      owner_name: r.opportunity_owner_id ? (names.get(r.opportunity_owner_id) ?? r.opportunity_owner_id) : null,
      lead_name: r.rfp_lead_id ? (names.get(r.rfp_lead_id) ?? r.rfp_lead_id) : null,
      lifecycle_state: r.lifecycle_state,
      support_tier: r.support_tier,
      package_completeness_state: r.package_completeness_state,
      submission_deadline: r.submission_deadline,
      submission_timezone: r.submission_timezone,
      deadline_source: deadlineSource.get(r.rfp_id) ?? null,
      // A CRM-only bid is worked outside the app until its package comes in.
      // A sent or closed RFP's stored next step and blocker were about getting it out: never shown.
      next_action: act ? act.title : isDone(r.lifecycle_state) ? null : (r.next_action ?? (tracked.has(r.rfp_id) ? "Tracked in the CRM" : null)),
      // The CRM line has no due date of its own: an old stored one would read as overdue.
      next_action_due_at: act ? act.dueAt : r.next_action ? r.next_action_due_at : null,
      next_action_href: act?.href ?? null,
      // D-355: the viewer's own RFP, by the rule the header, the rail and Today read, so its late marks are blue here too.
      mine: viewer ? isPersonsOwn(r, viewer, waitsOnViewer.has(r.rfp_id)) : false,
      next_step_by: mine ? actorName(mine.by, names) : null,
      next_step_at: mine ? mine.at : null,
      blocker: isDone(r.lifecycle_state) ? null : r.blocker,
      work_started_before_decision: r.work_started_before_decision,
      ...(signals.get(r.rfp_id) ?? NO_SIGNALS),
      // D-332: once the deadline has gone by, its expert questions no longer wait on anyone (as on Today).
      ...(asksLive(r, now) ? {} : { awaiting_sme_count: 0 }),
      spend_usd: spend.get(r.rfp_id) ?? 0,
      job: running.get(r.rfp_id) ?? null,
    };
    return { ...base, priority: priorityLevel(base, now), schedule: riskLevel(base, now), handoff: handoffCard(base, now) };
  });
  return prioritize(rows, now);
}
