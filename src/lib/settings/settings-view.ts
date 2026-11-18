import { and, desc, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { isAgentActor } from "@/lib/domain/actor-kind";
import { policy } from "@/config/policy";
import { getSpendWindowStart } from "@/lib/ai-gateway/settings";
import { aiSeatCounts, allowanceFor, allowancePeriod, personWindowStart, ceilingFor, ceilingSource, jevBatchLimit, jevCallsToday, jevDailyLimit, spendByOwner, spendWindowStart, systemReserve } from "@/lib/ai-gateway/spend";
import type { Role } from "@/lib/auth/accounts";
import { SYSTEM_OWNER } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { AI_PROVIDER, type AiProvider } from "@/lib/domain/enums";
import { accounts, ai_runs, people, rfp_opportunities } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { DAY_MS } from "@/lib/time/day";

export interface SpendRow {
  provider: AiProvider;
  ceiling_usd: number;
  ceiling_source: "env" | "per_user" | "policy";
  /** D-178: the allowance per person and how many people it counts, when the ceiling is per person. */
  per_user?: { usd: number; seats: number; super_admin?: { usd: number; seats: number } };
  /** What the gateway counts against the ceiling: this window, TypeSafe judge runs excluded. */
  spent_usd: number;
  reached: boolean;
  /** D-182: what work people and agents started has spent, against their share of the ceiling. */
  people_usd: number;
  people_limit_usd: number;
}

/** D-182: one owner's week, the providers added together. */
export interface OwnerWeek {
  owner: string;
  /** A person's name, "System work" or the agent's name. */
  name: string;
  kind: "person" | "agent" | "system";
  role: Role | null;
  usd: number;
  /** A person's allowance. The system and agents have none: the pool and an agent's daily cap hold them. */
  allowance_usd: number | null;
  /** What the allowance and `usd` cover: a super admin's day, everyone else's week (D-207). */
  period: "day" | "week";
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
  /** D-182: each person's week, then agents and system work. */
  by_owner: OwnerWeek[];
  /** Jev reads in the last 24 hours against the daily limit. */
  jev: JevView;
}

/** The day's reads by the feature that asked, what they cost, and the share batch work may use. */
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
  const since = new Date(now.getTime() - DAY_MS).toISOString();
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
  const started = db
    .select({ provider: ai_runs.provider, total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(since, ne(ai_runs.spend_owner, SYSTEM_OWNER), sql`coalesce(${ai_runs.judge_adapter}, '') != 'typesafe'`))
    .groupBy(ai_runs.provider)
    .all();
  const startedBy = Object.fromEntries(started.map((r) => [r.provider, r.total]));

  const spend = AI_PROVIDER.map((provider) => {
    const ceiling_usd = ceilingFor(provider, db);
    const spent_usd = spentBy[provider] ?? 0;
    const ceiling_source = ceilingSource(provider);
    const each = policy.spend.per_user_usd.value[provider];
    const seats = aiSeatCounts(db);
    const per_user =
      ceiling_source === "per_user" && each !== undefined
        ? { usd: each, seats: seats.writers, ...(seats.superAdmins ? { super_admin: { usd: Math.max(each, policy.spend.super_admin_usd.value), seats: seats.superAdmins } } : {}) }
        : undefined;
    const people_usd = startedBy[provider] ?? 0;
    const people_limit_usd = ceiling_usd * (1 - systemReserve());
    return { provider, ceiling_usd, ceiling_source, per_user, spent_usd, reached: spent_usd >= ceiling_usd && (ceiling_usd > 0 || spent_usd > 0), people_usd, people_limit_usd };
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

  return { spend, total_usd: total?.total ?? 0, window_start, by_rfp, by_owner: weekByOwner(db, window_start), jev: jevView(db) };
}

/**
 * D-182. Each person's week against their allowance: everyone who can sign in, spent or not, then
 * anyone else charged this week (an agent, the demo actor with sign-in off) and system work last.
 */
function weekByOwner(db: Db, since: string): OwnerWeek[] {
  const spent = new Map(spendByOwner(db, since).map((r) => [r.owner, r.usd]));
  // D-207: a super admin's allowance is a day's, so their row counts today, not the week.
  const today = new Map(spendByOwner(db, personWindowStart(since, "day")).map((r) => [r.owner, r.usd]));
  const signIns = db
    .select({ actor_id: accounts.actor_id, role: accounts.role, name: people.name })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(isNull(accounts.turned_off_at))
    .all();
  const row = (owner: string, name: string, role: Role | null): OwnerWeek => {
    const kind = owner === SYSTEM_OWNER ? "system" : isAgentActor(owner) ? "agent" : "person";
    const period = kind === "person" ? allowancePeriod(db, owner) : "week";
    const usd = (period === "day" ? today : spent).get(owner) ?? 0;
    const allowance_usd = kind === "person" ? allowanceFor(db, owner) : null;
    return { owner, name, kind, role, usd, allowance_usd, period, reached: allowance_usd !== null && usd >= allowance_usd };
  };
  const listed = new Set(signIns.map((a) => a.actor_id));
  const people_ = signIns.map((a) => row(a.actor_id, a.name, a.role)).sort((a, b) => b.usd - a.usd || a.name.localeCompare(b.name));
  const others = [...spent.keys()].filter((o) => !listed.has(o) && o !== SYSTEM_OWNER).map((o) => row(o, isAgentActor(o) ? o.slice("agent.".length) : actorName(o), null));
  return [...people_, ...others, row(SYSTEM_OWNER, "System work", null)];
}
