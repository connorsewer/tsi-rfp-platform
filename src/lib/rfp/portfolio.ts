import { inArray, sql } from "drizzle-orm";
import { rfpShortName } from "@/components/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { jobs, people, rfp_opportunities } from "@/lib/domain/schema";
import { rfpSignalCounts } from "@/lib/intake/intake";
import { handoffCard, prioritize, priorityLevel, riskLevel } from "@/lib/shell/prioritize";
import type { PortfolioRow } from "./portfolio-views";

const NO_SIGNALS = { open_gate_count: 0, at_risk_milestone_count: 0, awaiting_sme_count: 0 };

/** rfps-portfolio.md. Every RFP in priority order with what the row needs, in a handful of reads. */
export function portfolioRows(db: Db, now = new Date()): PortfolioRow[] {
  const all = db.select().from(rfp_opportunities).all();
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const signals = rfpSignalCounts(db);
  const spend = new Map(
    db.all<{ rfp_id: string; usd: number }>(sql`select rfp_id, coalesce(sum(cost_usd), 0) as usd from ai_runs where rfp_id is not null group by rfp_id`).map((r) => [r.rfp_id, Number(r.usd)] as const),
  );
  const running = new Map<string, string>();
  for (const j of db.select().from(jobs).where(inArray(jobs.status, ["queued", "running"])).all()) {
    if (j.rfp_id && !running.has(j.rfp_id)) running.set(j.rfp_id, j.progress_message ?? `${j.kind} running`);
  }

  const rows = all.map((r) => {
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
      next_action: r.next_action,
      next_action_due_at: r.next_action_due_at,
      blocker: r.blocker,
      work_started_before_decision: r.work_started_before_decision,
      ...(signals.get(r.rfp_id) ?? NO_SIGNALS),
      spend_usd: spend.get(r.rfp_id) ?? 0,
      job: running.get(r.rfp_id) ?? null,
    };
    return { ...base, priority: priorityLevel(base, now), schedule: riskLevel(base, now), handoff: handoffCard(base, now) };
  });
  return prioritize(rows, now);
}
