import { and, desc, eq, gte, sql } from "drizzle-orm";
import { policy } from "@/config/policy";
import { getSpendWindowStart } from "@/lib/ai-gateway/settings";
import { aiSeats, ceilingFor, ceilingSource, jevBatchLimit, jevCallsToday, jevDailyLimit, spendWindowStart } from "@/lib/ai-gateway/spend";
import type { Db } from "@/lib/domain/db";
import { AI_PROVIDER, type AiProvider } from "@/lib/domain/enums";
import { ai_runs, rfp_opportunities } from "@/lib/domain/schema";

export interface SpendRow {
  provider: AiProvider;
  ceiling_usd: number;
  ceiling_source: "env" | "per_user" | "policy";
  /** D-178: the allowance per person and how many people it counts, when the ceiling is per person. */
  per_user?: { usd: number; seats: number };
  /** What the gateway counts against the ceiling: this window, TypeSafe judge runs excluded. */
  spent_usd: number;
  reached: boolean;
}

export interface RfpSpendRow {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  solicitation_number: string | null;
  total_usd: number;
  runs: number;
}

export interface SettingsView {
  spend: SpendRow[];
  total_usd: number;
  window_start: string | null;
  by_rfp: RfpSpendRow[];
  /** AI plan phase 1: Jev reads in the last 24 hours against the daily limit. */
  jev: JevView;
}

/** Jev audit: the day's reads by the feature that asked, what they cost, and the share batch work may use. */
export interface JevView {
  calls: number;
  limit: number;
  /** Library cleanup and scripts stop here; the rest is kept for live RFP work. */
  batch_limit: number;
  usd: number;
  by_feature: Array<{ feature: string; calls: number }>;
}

/** What each feature's reads are called on Settings › System. */
export const JEV_FEATURE_LABEL: Record<string, string> = {
  intake_triage: "Intake labels",
  field_check: "RFP field read-back",
  file_reference: "Reference files",
  contract_position: "Contract positions",
  placement: "Compliance placements",
  outcome_result: "Outcome notes",
  addendum_answer: "Addendum answers",
  draft_read: "Coverage and commits",
  gate_check: "Gate second opinion",
  bid_scores: "Bid scores",
  addendum_impact: "Addendum changes",
  rerank: "Source ranking",
  subject_route: "Expert routing",
  reworded: "Same-question links",
  citation: "Sentence checks",
  coverage: "Coverage",
  stale_read: "Out-of-date sources",
  binding: "Commits TSI",
  promise: "Promise checks",
  number_check: "Number checks",
  expert_reply: "Expert replies",
  loss_themes: "Loss reasons",
  library_tagging: "Library tagging",
  library_stale: "Library out-of-date reads",
  library_refine: "Library duplicates",
  library_families: "Answer families",
  library_inbox: "Library Inbox",
  library_facts: "Library facts check",
  eval: "Evals",
  selfcheck: "Self-check",
  unlabelled: "Before labels",
};

/** Jev reads in the last 24 hours, by the feature that asked (reads before the audit have none). */
export function jevView(db: Db, now: Date = new Date()): JevView {
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const rows = db
    .select({ feature: sql<string | null>`json_extract(${ai_runs.output}, '$.feature')`, calls: sql<number>`count(*)`, usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(eq(ai_runs.judge_adapter, "typesafe"), eq(ai_runs.status, "ok"), gte(ai_runs.generated_at, since)))
    .groupBy(sql`json_extract(${ai_runs.output}, '$.feature')`)
    .all();
  const by_feature = rows.map((r) => ({ feature: r.feature ?? "unlabelled", calls: r.calls })).sort((a, b) => b.calls - a.calls || a.feature.localeCompare(b.feature));
  return { calls: jevCallsToday(db, now), limit: jevDailyLimit(), batch_limit: jevBatchLimit(), usd: rows.reduce((s, r) => s + r.usd, 0), by_feature };
}

/**
 * settings.md (WO-UI-29) Spend. Reads the same numbers `ensureSpendAllowed` checks, without its
 * side effect of pinning the window start, so the page never writes on render.
 */
export async function settingsView(db: Db): Promise<SettingsView> {
  const window_start = spendWindowStart(await getSpendWindowStart(db));
  const since = gte(ai_runs.generated_at, window_start);
  const counted = db
    .select({ provider: ai_runs.provider, total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(since, sql`coalesce(${ai_runs.judge_adapter}, '') != 'typesafe'`))
    .groupBy(ai_runs.provider)
    .all();
  const spentBy = Object.fromEntries(counted.map((r) => [r.provider, r.total]));

  const spend = AI_PROVIDER.map((provider) => {
    const ceiling_usd = ceilingFor(provider, db);
    const spent_usd = spentBy[provider] ?? 0;
    const ceiling_source = ceilingSource(provider);
    const each = policy.spend.per_user_usd.value[provider];
    const per_user = ceiling_source === "per_user" && each !== undefined ? { usd: each, seats: aiSeats(db) } : undefined;
    return { provider, ceiling_usd, ceiling_source, per_user, spent_usd, reached: spent_usd >= ceiling_usd && (ceiling_usd > 0 || spent_usd > 0) };
  });

  const total = db.select({ total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` }).from(ai_runs).get();

  const by_rfp = db
    .select({
      rfp_id: rfp_opportunities.rfp_id,
      rfp_name: rfp_opportunities.rfp_name,
      issuer_name: rfp_opportunities.issuer_name,
      solicitation_number: rfp_opportunities.solicitation_number,
      total_usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)`,
      runs: sql<number>`count(${ai_runs.ai_run_id})`,
    })
    .from(ai_runs)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, ai_runs.rfp_id))
    .groupBy(rfp_opportunities.rfp_id)
    .orderBy(desc(sql`sum(${ai_runs.cost_usd})`))
    .all();

  return { spend, total_usd: total?.total ?? 0, window_start, by_rfp, jev: jevView(db) };
}
