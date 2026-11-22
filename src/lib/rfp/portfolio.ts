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
import { listsOpenWork, openWorkMany } from "./open-work-lines";
import { QUIET_KINDS } from "@/lib/chain/queue";
import { hiddenPractice } from "@/lib/tour/practice-scope";
import { peopleNames } from "@/lib/people/roster";
import { personNextStep, removedNextStep } from "./next-step";
import { actorName } from "@/lib/shell/people";

const NO_SIGNALS = { open_gate_count: 0, at_risk_milestone_count: 0, awaiting_sme_count: 0 };

/**
 * rfps-portfolio.md. Every RFP in priority order with what the row needs, in a handful of reads.
 * The next action is the RFP's top open act on Today when `acts` are passed, linked to
 * where it's done. A next step a person set shows over it while it holds (D-213, D-481 step 5: nothing else
 * writes the stored line, and a person's line clears by itself when the work it was written over is done).
 * D-481 step 3: from drafting to the send, the next step is the RFP's next open-work line (unless the viewer
 * has a move of their own there, which leads as it leads the header) and the row counts its open lines, the
 * same words and count as the RFP's own Overview, chip and drawer.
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
  // The viewer's own top act on each RFP: their move leads the row, as it leads the RFP's header.
  const topMine = new Map<string, Act>();
  for (const a of [...acts].filter(isMyMove).sort(compareActs)) if (a.rfpId && !topMine.has(a.rfpId)) topMine.set(a.rfpId, a);
  const open = openWorkMany(
    db,
    all.filter((r) => listsOpenWork(r.lifecycle_state)).map((r) => r.rfp_id),
    { viewer: new Set(viewer ?? []), now },
  );

  const rows = all.map((r) => {
    // D-213: a person's next step holds over Today's act until they take it off or the work it was written over is done.
    const checks = open.get(r.rfp_id);
    const openChecks = checks ? new Set(checks.lines.map((l) => l.check)) : null;
    const mine = personNextStep(r, openChecks);
    const removed = mine ? null : removedNextStep(r, openChecks);
    // From drafting, the RFP's next open-work line, unless the viewer has a move of their own on it.
    const own = topMine.get(r.rfp_id);
    const work = own ? undefined : open.get(r.rfp_id);
    // The next line that can start; while none can, the first line, with no press.
    const line = mine || !work ? undefined : (work.next ?? work.lines[0]);
    const act = mine || work ? undefined : (own ?? topAct.get(r.rfp_id));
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
      // A CRM-only bid is worked outside the app until its package comes in. A stage's old stored line is
      // never shown (D-481 step 5): only a person's, open work's or Today's.
      next_action: mine ? mine.text : line ? line.words : work ? null : act ? act.title : isDone(r.lifecycle_state) ? null : tracked.has(r.rfp_id) ? "Tracked in the CRM" : null,
      // Only a person's line keeps a stored due date; the CRM line has none of its own.
      next_action_due_at: mine ? r.next_action_due_at : line || work ? null : act ? act.dueAt : null,
      next_action_href: line ? (line.can ? (line.place?.href ?? null) : null) : (act?.href ?? null),
      // D-481 step 3: how many open-work lines the RFP has; null before drafting, where open work is not the list.
      open_count: open.get(r.rfp_id)?.lines.length ?? null,
      // D-355: the viewer's own RFP, by the rule the header, the rail and Today read, so its late marks are blue here too.
      mine: viewer ? isPersonsOwn(r, viewer, waitsOnViewer.has(r.rfp_id)) : false,
      next_step_by: mine ? actorName(mine.by, names) : null,
      next_step_at: mine ? mine.at : null,
      next_step_removed: removed ? { text: removed.text, by: actorName(removed.by, names), at: removed.at, due: r.next_action_due_at } : null,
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
