import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, response_items, sme_questions, type GovernanceFlag } from "@/lib/domain/schema";
import type { ResponseItemRow } from "./states";
import { weakestCheck } from "@/lib/draft/confidence";
import { checkedVersions } from "@/lib/governance/run";
import { policy } from "@/config/policy";
import { storedBinding } from "./binding";
import { byRisk } from "./risk-order";
import { byWeight, scoringWeights } from "@/lib/draft/bid-context";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * WO-review item 2. What a reviewer reads first, and why. The order is the whole
 * point: the answer most likely to cost TSI something sits at the top. The
 * order itself is `byRisk` (risk-order.ts), shared with Today and Write.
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
  /** Open expert questions on this answer, worst status first. */
  sme_statuses: string[];
  /** D-044: the binding read says it commits TSI. */
  binding: boolean;
  checked: boolean;
}

/**
 * The answers among `latest` that commit TSI, from the binding reads already
 * logged (no call). Only the read of each version's own words counts, so an edit
 * that wasn't read again isn't taken as committing TSI or not until its check lands.
 */
export function committingTsi(
  db: Db,
  latest: ReadonlyArray<Pick<ResponseItemRow, "response_item_id" | "requirement_id" | "response_text">>,
  requirementText: (requirement_id: string) => string,
): Set<string> {
  const reads = storedBinding(
    db,
    latest.map((v) => ({ key: v.response_item_id, requirement: requirementText(v.requirement_id), answer: v.response_text })),
  );
  const accept = policy.drafting.binding_accept.value;
  return new Set([...reads].filter(([, p]) => p >= accept).map(([id]) => id));
}

function countFlags(flags: GovernanceFlag[]): FlagCounts {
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

/** Riskiest first, then the shakiest confidence, then package order. */
export function triageQueue(db: Db, rfp_id: string): TriageRow[] {
  const items = db.select().from(response_items).where(eq(response_items.rfp_id, rfp_id)).all();
  const answered = db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id));
  const reqs = new Map(
    db
      .select()
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), inArray(requirements.requirement_id, answered)))
      .all()
      .map((r) => [r.requirement_id, r] as const),
  );
  const questions = db.select().from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all();

  // Only the version a reviewer would act on.
  const latest = new Map<string, ResponseItemRow>();
  for (const item of items) if ((latest.get(item.requirement_id)?.version ?? 0) < item.version) latest.set(item.requirement_id, item);

  const binding = committingTsi(db, [...latest.values()], (id) => reqs.get(id)?.requirement_text ?? "");
  const checked = checkedVersions(db, [...latest.values()].map((v) => v.response_item_id));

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
        binding: binding.has(response_item.response_item_id),
        checked: checked.has(response_item.response_item_id),
      },
    ];
  });

  const heaviest = byWeight(scoringWeights(db, rfp_id));
  return byRisk(
    rows,
    (r) => ({ flags: r.response_item.governance_flags, binding: r.binding, risk_score: r.risk_score, checked: r.checked }),
    // D-114: among equal risk, the heaviest-scored question first.
    (a, b) => heaviest(a.requirement.requirement_id, b.requirement.requirement_id) || (a.confidence_overall ?? 1) - (b.confidence_overall ?? 1) || a.requirement.ordinal - b.requirement.ordinal,
  );
}

/**
 * Each answer waiting on review's place in the risk order, by response item.
 * Write lands on the first and opens them in this order, as Today does.
 */
export function reviewRanks(db: Db, rfp_id: string): Map<string, number> {
  return new Map(
    triageQueue(db, rfp_id)
      .filter((r) => !isApprovedStatus(r.response_item.status) && r.response_item.status !== "not_started")
      .map((r, i) => [r.response_item.response_item_id, i] as const),
  );
}
