import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { content_items, facts_registry, response_items, workflow_events, type GovernanceFlag } from "@/lib/domain/schema";
import { certificationCheck } from "./certifications";
import { numberCheck } from "./numbers";
import { promiseCheck, type PromiseSource } from "./promises";
import { trustFlags } from "./trust";
import { proseText } from "@/lib/text/rich";

/**
 * WO-governance item 5. The four checks in one pass over one drafted answer.
 * It appends: `citation_check` flags belong to the draft module and survive a
 * re-run, and nothing here writes a trust status or rewrites a draft.
 */

/** The kinds this module owns. A re-run replaces these and leaves the rest alone. */
const OWNED: GovernanceFlag["kind"][] = ["number_check", "d3_certification", "trust_status", "promise_expansion", "restricted_source"];

export interface GovernanceRunResult {
  flags: GovernanceFlag[];
  counts: Record<GovernanceFlag["verdict"], number>;
  risk_score: number;
  promise_risk: number;
  status: (typeof response_items.$inferSelect)["status"];
  /** Judge calls made across the number and promise checks. */
  calls: number;
  /** True when the judge was unreachable: numbers were matched by value alone. */
  fallback: boolean;
  cost_usd: number;
}

export function countVerdicts(flags: GovernanceFlag[]): Record<GovernanceFlag["verdict"], number> {
  const counts = { green: 0, amber: 0, red: 0, blocked: 0 };
  for (const flag of flags) counts[flag.verdict] += 1;
  return counts;
}

/**
 * Review triage, 1–5: 1 is clean, 5 needs a person now.
 *   1 + 3 per blocked + 2 per red + 0.5 per amber, capped at 5.
 * ponytail: starting values, not a calibrated model. Tune them against the
 * reviewers' own triage once the demo has run.
 */
export function riskScore(counts: Record<GovernanceFlag["verdict"], number>): number {
  return Math.min(5, 1 + 3 * counts.blocked + 2 * counts.red + 0.5 * counts.amber);
}

/** The certifications row the check compares against: the overlay's when there is one. */
function certificationsRow(db: Db): string | undefined {
  const rows = db.select().from(facts_registry).where(eq(facts_registry.label, "Certifications")).all();
  return (rows.find((r) => r.source === "demo_overlay") ?? rows[0])?.value_text;
}

export async function runGovernance(
  db: Db,
  gateway: AiGateway,
  response_item_id: string,
  correlation_id: string,
): Promise<GovernanceRunResult> {
  const item = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!item) throw new Error(`runGovernance: no response item ${response_item_id}`);

  // D-060: the checks read the words, not the bold, italic and list marks.
  const words = proseText(item.response_text);
  const numbers = await numberCheck(db, gateway, words, correlation_id, item.rfp_id);
  const certifications = certificationCheck(words, certificationsRow(db));
  const trust = trustFlags(db, item);

  const sources: PromiseSource[] = item.source_content_item_ids.length
    ? db
        .select()
        .from(content_items)
        .where(inArray(content_items.content_item_id, item.source_content_item_ids))
        .all()
        .map((s) => ({ content_item_id: s.content_item_id, title: s.title, text: proseText(s.content_text_or_reference) }))
    : [];
  const promises = await promiseCheck(gateway, words, sources, correlation_id, item.rfp_id);

  const flags = [...numbers.flags, ...certifications, ...trust, ...promises.flags];
  const counts = countVerdicts(flags);
  const risk_score = riskScore(counts);

  const profile = item.confidence_profile ? { ...item.confidence_profile, promise_risk: promises.promise_risk } : null;
  // A blocked claim is Compliance's call, not the drafter's (AGENTS.md rule 12).
  const blocked = counts.blocked > 0;
  const status = blocked ? "needs_domain_review" : item.status;
  const required_domain_reviews = blocked ? [...new Set([...item.required_domain_reviews, "compliance"])] : item.required_domain_reviews;

  db.update(response_items)
    .set({
      governance_flags: [...item.governance_flags.filter((f) => !OWNED.includes(f.kind)), ...flags],
      confidence_profile: profile,
      risk_score,
      status,
      required_domain_reviews,
    })
    .where(eq(response_items.response_item_id, response_item_id))
    .run();

  db.insert(workflow_events)
    .values({
      correlation_id,
      rfp_id: item.rfp_id,
      event_type: "response_item.governance_checked",
      actor_type: "system",
      actor_id: "governance.runGovernance",
      previous_state: item.status,
      new_state: status,
      related_object_type: "response_item",
      related_object_id: response_item_id,
      metadata: {
        ...counts,
        risk_score,
        promise_risk: promises.promise_risk,
        judge_calls: numbers.calls + promises.calls,
        number_check_fallback: numbers.fallback,
      },
    })
    .run();

  return {
    flags,
    counts,
    risk_score,
    promise_risk: promises.promise_risk,
    status,
    calls: numbers.calls + promises.calls,
    fallback: numbers.fallback,
    cost_usd: numbers.cost_usd + promises.cost_usd,
  };
}

/**
 * Audit W-01. Which of these answer versions have had the checks run. An edit writes a new
 * version with no flags, so an empty flag list alone can't tell "clean" from "never checked".
 */
export function checkedVersions(db: Db, response_item_ids: string[]): Set<string> {
  if (!response_item_ids.length) return new Set();
  return new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "response_item.governance_checked"), inArray(workflow_events.related_object_id, response_item_ids)))
      .all()
      .map((e) => e.id!)
      .filter(Boolean),
  );
}
