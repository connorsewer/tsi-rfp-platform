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
 * 3. A gap in the chain: a stage event whose previous_state differs from the new_state of the stage event before
 *    it. This finds a silent write that a later recorded move hid, such as an old CRM reset followed by a real
 *    CRM change, which check 1 cannot see.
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

export interface ChainGap extends DriftRow {
  /** The event's own previous_state. `recorded` is the new_state of the stage event before it. */
  found: string;
}

export interface StageDrift {
  silent: DriftRow[];
  backToAnalysis: DriftRow[];
  chainGaps: ChainGap[];
}

const AFTER_ANALYSIS = new Set([
  "decision_package_ready", "decision_pending", "work_started_decision_pending", "no_pursue_closed", "pursue_approved", "tier_assigned", "kickoff_pending", "planning",
  "drafting", "owner_review", "domain_review", "final_qa", "submission_ready", "submitted", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed",
]);

export function stageDrift(db: BetterSqlite3.Database): StageDrift {
  const types = STAGE_EVENTS.map((t) => `'${t}'`).join(", ");
  const practice = new Set((db.prepare("select rfp_id from practice_rfps").all() as Array<{ rfp_id: string }>).map((r) => r.rfp_id));
  const rfps = db.prepare("select rfp_id, rfp_name, lifecycle_state from rfp_opportunities").all() as Array<{ rfp_id: string; rfp_name: string; lifecycle_state: string }>;
  // Every stage event, in order. Checks 1 and 2 read only the moves; check 3 reads them all, since an event that
  // keeps the stage (an outcome without a close, a re-authorization) still names the stage it found.
  const events = db
    .prepare(`select rfp_id, previous_state, new_state, event_at from workflow_events where rfp_id is not null and event_type in (${types}) and new_state is not null order by sequence`)
    .all() as Array<{ rfp_id: string; previous_state: string | null; new_state: string; event_at: string }>;
  const byRfp = new Map<string, typeof events>();
  for (const e of events) {
    const list = byRfp.get(e.rfp_id);
    if (list) list.push(e);
    else byRfp.set(e.rfp_id, [e]);
  }

  const silent: DriftRow[] = [];
  const backToAnalysis: DriftRow[] = [];
  const chainGaps: ChainGap[] = [];
  for (const r of rfps) {
    const all = byRfp.get(r.rfp_id) ?? [];
    const row = (recorded: string, at: string): DriftRow => ({ rfp_id: r.rfp_id, name: r.rfp_name, stage: r.lifecycle_state, recorded, at, practice: practice.has(r.rfp_id) });
    for (let i = 1; i < all.length; i++) {
      const found = all[i].previous_state;
      if (found !== null && found !== all[i - 1].new_state) chainGaps.push({ ...row(all[i - 1].new_state, all[i].event_at), found });
    }
    const moves = all.filter((e) => (e.previous_state ?? "") !== e.new_state);
    if (!moves.length) continue;
    const last = moves[moves.length - 1];
    if (last.new_state !== r.lifecycle_state) silent.push(row(last.new_state, last.event_at));
    const back = moves.find((m) => m.new_state === "analysis_in_progress" && m.previous_state && AFTER_ANALYSIS.has(m.previous_state));
    if (back) backToAnalysis.push(row(back.previous_state!, back.event_at));
  }
  return { silent, backToAnalysis, chainGaps };
}
