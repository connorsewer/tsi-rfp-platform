import type BetterSqlite3 from "better-sqlite3";
import { STAGE_EVENTS } from "./moves";

/**
 * D-437, read only. Two kinds of drift between an RFP's stage and its stage events:
 *
 * 1. The stage differs from the new_state of its last stage move: a write that left no event, such as the
 *    CRM sync that copied its stage over an RFP before D-437. RFPs with no stage event at all (CRM-only RFPs
 *    that never moved) are left out.
 * 2. The events show a move back to analysis_in_progress after a later stage: the package read that used a
 *    stage it had read minutes before.
 *
 * Practice RFPs are listed apart. Nothing here writes.
 */

export interface DriftRow {
  rfp_id: string;
  name: string;
  stage: string;
  /** The last stage move's new_state, or the later stage it went back from. */
  recorded: string;
  at: string;
  practice: boolean;
}

export interface StageDrift {
  silent: DriftRow[];
  backToAnalysis: DriftRow[];
}

const AFTER_ANALYSIS = new Set([
  "decision_package_ready", "decision_pending", "work_started_decision_pending", "no_pursue_closed", "pursue_approved", "tier_assigned", "kickoff_pending", "planning",
  "drafting", "owner_review", "domain_review", "final_qa", "submission_ready", "submitted", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed",
]);

export function stageDrift(db: BetterSqlite3.Database): StageDrift {
  const types = STAGE_EVENTS.map((t) => `'${t}'`).join(", ");
  const practice = new Set((db.prepare("select rfp_id from practice_rfps").all() as Array<{ rfp_id: string }>).map((r) => r.rfp_id));
  const rfps = db.prepare("select rfp_id, rfp_name, lifecycle_state from rfp_opportunities").all() as Array<{ rfp_id: string; rfp_name: string; lifecycle_state: string }>;
  const events = db
    .prepare(`select rfp_id, previous_state, new_state, event_at from workflow_events where rfp_id is not null and event_type in (${types}) and new_state is not null and coalesce(previous_state, '') != new_state order by sequence`)
    .all() as Array<{ rfp_id: string; previous_state: string | null; new_state: string; event_at: string }>;
  const byRfp = new Map<string, typeof events>();
  for (const e of events) byRfp.set(e.rfp_id, [...(byRfp.get(e.rfp_id) ?? []), e]);

  const silent: DriftRow[] = [];
  const backToAnalysis: DriftRow[] = [];
  for (const r of rfps) {
    const moves = byRfp.get(r.rfp_id);
    if (!moves?.length) continue;
    const row = (recorded: string, at: string): DriftRow => ({ rfp_id: r.rfp_id, name: r.rfp_name, stage: r.lifecycle_state, recorded, at, practice: practice.has(r.rfp_id) });
    const last = moves[moves.length - 1];
    if (last.new_state !== r.lifecycle_state) silent.push(row(last.new_state, last.event_at));
    const back = moves.find((m) => m.new_state === "analysis_in_progress" && m.previous_state && AFTER_ANALYSIS.has(m.previous_state));
    if (back) backToAnalysis.push(row(back.previous_state!, back.event_at));
  }
  return { silent, backToAnalysis };
}
