import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, response_items, sme_questions, type GovernanceFlag } from "@/lib/domain/schema";
import type { ResponseItemRow } from "./states";
import { weakestCheck } from "@/lib/draft/confidence";

/**
 * WO-review item 2. What a reviewer reads first, and why. The order is the whole
 * point: the answer most likely to cost TSI something sits at the top.
 */

export type FlagCounts = Record<GovernanceFlag["verdict"], number>;

export interface TriageRow {
  response_item: ResponseItemRow;
  requirement: typeof requirements.$inferSelect;
  /** Written by governance. Null until it has run. */
  risk_score: number | null;
  /** Standing in for `risk_score` when governance has not scored this answer. */
  derived_risk: number;
  counts: FlagCounts;
  confidence_overall: number | null;
  required_reviews: string[];
  /** Open SME questions on this answer, worst status first. */
  sme_statuses: string[];
}

export function countFlags(flags: GovernanceFlag[]): FlagCounts {
  const counts: FlagCounts = { blocked: 0, red: 0, amber: 0, green: 0 };
  for (const flag of flags) counts[flag.verdict] += 1;
  return counts;
}

/**
 * ponytail: a lookup, not a model. The judge's 1–5 triage score is governance's
 * job; this only has to keep an unscored answer in roughly the right place.
 */
export function riskFromFlags(flags: GovernanceFlag[]): number {
  const c = countFlags(flags);
  if (c.blocked > 0) return 5;
  if (c.red > 0) return 4;
  if (c.amber > 0) return 3;
  return 1;
}

/** Worst first: blocked, then red, then amber, then the shakiest confidence. */
export function triageQueue(db: Db, rfp_id: string): TriageRow[] {
  const items = db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all();
  const reqs = new Map(
    db
      .select()
      .from(requirements)
      .where(eq(requirements.rfp_id, rfp_id))
      .all()
      .map((r) => [r.requirement_id, r] as const),
  );
  const questions = db.select().from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all();

  // Only the version a reviewer would act on.
  const latest = new Map<string, ResponseItemRow>();
  for (const item of items) if ((latest.get(item.requirement_id)?.version ?? 0) < item.version) latest.set(item.requirement_id, item);

  const rows = [...latest.values()].flatMap<TriageRow>((response_item) => {
    const requirement = reqs.get(response_item.requirement_id);
    if (!requirement) return [];
    return [
      {
        response_item,
        requirement,
        risk_score: response_item.risk_score,
        derived_risk: riskFromFlags(response_item.governance_flags),
        counts: countFlags(response_item.governance_flags),
        confidence_overall: response_item.confidence_profile ? weakestCheck(response_item.confidence_profile, { claims: response_item.claims.length }) : null,
        required_reviews: response_item.required_domain_reviews,
        sme_statuses: questions.filter((q) => q.response_item_id === response_item.response_item_id).map((q) => q.status),
      },
    ];
  });

  return rows.sort(
    (a, b) =>
      (b.risk_score ?? -1) - (a.risk_score ?? -1) ||
      // blocked sits above red: a claim compliance will not let out is worse than one a source contradicts.
      b.counts.blocked - a.counts.blocked ||
      b.counts.red - a.counts.red ||
      b.counts.amber - a.counts.amber ||
      (a.confidence_overall ?? 1) - (b.confidence_overall ?? 1),
  );
}
