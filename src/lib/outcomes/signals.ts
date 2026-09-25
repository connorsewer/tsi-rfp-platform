import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { answer_outcome_marks, outcome_records, response_items, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { notPractice } from "@/lib/tour/practice-scope";
import { notDuplicate } from "@/lib/rfp/duplicates";

/**
 * The read side of the post-mortem loop that library search uses. Kept apart from
 * outcomes.ts, which writes events through export/paths (node:fs): search is reachable
 * from client components, and Turbopack refuses node:fs in a client chunk.
 */

/** Latest outcome per RFP. D-132: practice RFPs stay out; every reader here counts across RFPs. */
export function latestOutcomes(db: Db): Map<string, typeof outcome_records.$inferSelect> {
  const latest = new Map<string, typeof outcome_records.$inferSelect>();
  const rows = db
    .select()
    .from(outcome_records)
    .where(notPractice(outcome_records.rfp_id))
    .orderBy(asc(outcome_records.confirmed_at))
    .all();
  for (const o of rows) latest.set(o.rfp_id, o);
  return latest;
}

/** A counted outcome is a win or a loss; nothing else says how a bid like this went. */
export type CountedOutcome = "won" | "lost";

type OutcomeRow = typeof outcome_records.$inferSelect;
type CountedRow = OutcomeRow & { final_outcome: CountedOutcome };

/**
 * The one rule for which outcomes count wherever the app says how past bids went: the
 * decision package's similar bids, the plan's win themes, the radar's fit line and the win rate (D-108,
 * D-109). Reconciled means both sides agree: the app's outcome and the CRM's disposition matched
 * (or the CRM import wrote it, which is the CRM's own record), or a person resolved the mismatch
 * (AGENTS.md rule 12). An outcome still waiting on the CRM, or an open mismatch, doesn't count.
 * Of those, only a win or a loss counts.
 */
export function countedOutcomes(db: Db): Map<string, CountedRow> {
  const latest = latestOutcomes(db);
  const mismatched = [...latest.values()].filter((o) => o.reconciliation_status === "mismatch").map((o) => o.outcome_record_id);
  const resolved = new Set(
    mismatched.length
      ? db
          .select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata })
          .from(workflow_events)
          .where(and(eq(workflow_events.event_type, "outcome.recorded"), inArray(workflow_events.related_object_id, mismatched)))
          .all()
          .filter((e) => (e.metadata as Record<string, unknown> | null)?.resolution === "mismatch_resolved")
          .map((e) => e.id)
      : [],
  );
  const counted = new Map<string, CountedRow>();
  for (const [rfp_id, o] of latest) {
    const agreed = o.reconciliation_status === "aligned" || (o.reconciliation_status === "mismatch" && resolved.has(o.outcome_record_id));
    if (agreed && (o.final_outcome === "won" || o.final_outcome === "lost")) counted.set(rfp_id, o as CountedRow);
  }
  return counted;
}

/**
 * What went out on a bid, as the search prior counts it (gaps review small fix, D-098): the
 * versions the latest receipt names, else, for a receipt from before those were kept, the
 * approved answers. Client-safe, unlike write/last-time's fuller read.
 */
function shippedSources(db: Db, rfp_id: string): Set<string> {
  const receipt = db.select({ ids: submission_receipts.shipped_response_item_ids }).from(submission_receipts).where(eq(submission_receipts.rfp_id, rfp_id)).orderBy(desc(submission_receipts.submitted_at)).get();
  if (receipt?.ids.length) {
    const rows = db.select({ sources: response_items.source_content_item_ids }).from(response_items).where(inArray(response_items.response_item_id, receipt.ids)).all();
    return new Set(rows.flatMap((r) => r.sources));
  }
  return new Set([...latestResponses(db, rfp_id, { approvedOnly: true }).values()].flatMap((a) => a.source_content_item_ids));
}

export interface OutcomeSignal {
  /** RFPs TSI won whose shipped answers cited this item. */
  won: number;
  lost: number;
  reuse: number;
  rework: number;
}

const emptySignal = (): OutcomeSignal => ({ won: 0, lost: 0, reuse: 0, rework: 0 });

/**
 * Per library item: how the answers that cited it fared. Wins and losses count each RFP
 * once, and only reconciled ones (`countedOutcomes`), read over what shipped; marks count the
 * marked answer's own citations.
 */
export function outcomeSignals(db: Db): Map<string, OutcomeSignal> {
  const signals = new Map<string, OutcomeSignal>();
  const bump = (id: string, key: keyof OutcomeSignal) => {
    const s = signals.get(id) ?? emptySignal();
    s[key] += 1;
    signals.set(id, s);
  };

  for (const [rfp_id, o] of countedOutcomes(db)) for (const id of shippedSources(db, rfp_id)) bump(id, o.final_outcome);

  // D-132: practice RFPs stay out; their marks never move real ranking. D-145: nor do a duplicate's.
  const marks = db.select().from(answer_outcome_marks).where(and(notPractice(answer_outcome_marks.rfp_id), notDuplicate(answer_outcome_marks.rfp_id))).orderBy(asc(answer_outcome_marks.marked_at)).all();
  const current = new Map(marks.map((m) => [`${m.rfp_id}:${m.requirement_id}`, m] as const));
  const ids = [...new Set([...current.values()].map((m) => m.response_item_id))];
  const cited = new Map(
    ids.length
      ? db
          .select({ id: response_items.response_item_id, sources: response_items.source_content_item_ids })
          .from(response_items)
          .where(inArray(response_items.response_item_id, ids))
          .all()
          .map((r) => [r.id, r.sources] as const)
      : [],
  );
  for (const m of current.values()) for (const id of new Set(cited.get(m.response_item_id) ?? [])) bump(id, m.mark);
  return signals;
}

/**
 * The ranking nudge, in bm25 points per unit (see OUTCOME_PRIOR_WEIGHT in retrieve/search).
 * A loss says nothing about one answer on its own, so only wins and marks move it.
 */
export function outcomePrior(s: OutcomeSignal | undefined): number {
  if (!s) return 0;
  return Math.max(-3, Math.min(3, s.won + s.reuse - s.rework));
}

/** Cited in two or more lost bids and never in a win or a reuse mark: worth a rework (D-033). */
export function inLossesOnly(s: OutcomeSignal | undefined): boolean {
  return !!s && s.lost >= 2 && s.won === 0 && s.reuse === 0;
}
