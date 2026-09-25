import { asc, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { answer_outcome_marks, outcome_records, response_items } from "@/lib/domain/schema";
import { notPractice } from "@/lib/tour/practice-scope";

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
 * once; marks count the marked answer's own citations.
 */
export function outcomeSignals(db: Db): Map<string, OutcomeSignal> {
  const signals = new Map<string, OutcomeSignal>();
  const bump = (id: string, key: keyof OutcomeSignal) => {
    const s = signals.get(id) ?? emptySignal();
    s[key] += 1;
    signals.set(id, s);
  };

  for (const [rfp_id, o] of latestOutcomes(db)) {
    if (o.final_outcome !== "won" && o.final_outcome !== "lost") continue;
    const cited = new Set([...latestResponses(db, rfp_id, { approvedOnly: true }).values()].flatMap((a) => a.source_content_item_ids));
    for (const id of cited) bump(id, o.final_outcome);
  }

  // D-132: practice RFPs stay out; their marks never move real ranking.
  const marks = db.select().from(answer_outcome_marks).where(notPractice(answer_outcome_marks.rfp_id)).orderBy(asc(answer_outcome_marks.marked_at)).all();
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
